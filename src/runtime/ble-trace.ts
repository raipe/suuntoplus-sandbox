// BLE traces: what passed between an app and its peripheral, with times, for replaying later.
//
// RecordingPeripheral wraps a peripheral (normally a real device) and records every request it passes on
// and every event the device sends, in order, with `t` in ms since the connect request. close is not
// recorded. ReplayPeripheral plays a trace back (see below).
import {
  ANSWER,
  BLE_EVENT,
  CONNECTION_CHAR_ID,
  answerCharId,
  type AnsweredOp,
  type BleEvent,
  type BleRequest,
  type Peripheral,
  type PeripheralHost,
} from './ble.ts';
import { SimulatedPeripheral } from './ble-simulated.ts';

export type TraceEntry = { t: number; request: BleRequest } | { t: number; event: BleEvent };

export interface BleTrace {
  format: 'suuntoplus-ble-trace';
  version: 1;
  /** When the connect request was made (ISO 8601). */
  recorded: string;
  /** The app's manifest name. */
  app?: string;
  device?: { name?: string; id?: string };
  entries: TraceEntry[];
}

/** Reads a trace file's text. Throws if it is not a trace this version can replay. */
export function parseTrace(json: string): BleTrace {
  let value: unknown;
  try {
    value = JSON.parse(json);
  } catch {
    throw new Error('not a BLE trace');
  }
  const t = value as Partial<BleTrace> | null;
  if (!t || typeof t !== 'object' || t.format !== 'suuntoplus-ble-trace') throw new Error('not a BLE trace');
  if (t.version !== 1) throw new Error(`unsupported BLE trace version ${String(t.version)}`);
  if (!Array.isArray(t.entries)) throw new Error('not a BLE trace');
  return t as BleTrace;
}

/** A trace as file text: indented, with each entry on one line. */
export function formatTrace(trace: BleTrace): string {
  const { entries, ...head } = trace;
  const top = JSON.stringify(head, null, 2).slice(0, -2); // without the closing "\n}"
  const lines = entries.map((e) => `    ${JSON.stringify(e)}`).join(',\n');
  return `${top},\n  "entries": [\n${lines}\n  ]\n}\n`;
}

export interface RecordingOptions {
  /** The app's name, for the trace. */
  app?: string;
  /** Milliseconds, for the entries' times. Default: performance.now. */
  clock?: () => number;
}

export class RecordingPeripheral implements Peripheral {
  /** The device recorded, if known; goes into the trace. */
  device?: { name?: string; id?: string };
  private readonly inner: Peripheral;
  private readonly clock: () => number;
  private readonly app?: string;
  private readonly entries: TraceEntry[] = [];
  private start: number | undefined;
  private recorded = '';

  constructor(inner: Peripheral, options: RecordingOptions = {}) {
    this.inner = inner;
    this.clock = options.clock ?? (() => performance.now());
    this.app = options.app;
  }

  attach(host: PeripheralHost): void {
    this.inner.attach({
      ...host,
      emit: (e) => {
        this.entries.push({ t: this.time(), event: e });
        host.emit(e);
      },
    });
  }

  request(req: BleRequest): void {
    let t: number;
    if (req.op === 'connect' && this.start === undefined) {
      this.start = this.clock();
      this.recorded = new Date().toISOString();
      t = 0;
    } else {
      t = this.time();
    }
    if (req.op !== 'close') this.entries.push({ t, request: req });
    this.inner.request(req);
  }

  advance(now: number): void {
    this.inner.advance?.(now);
  }

  /** The trace so far. */
  trace(): BleTrace {
    const t: BleTrace = {
      format: 'suuntoplus-ble-trace',
      version: 1,
      recorded: this.recorded,
      entries: [...this.entries],
    };
    if (this.app !== undefined) t.app = this.app;
    if (this.device) t.device = this.device;
    return t;
  }

  private time(): number {
    return this.start === undefined ? 0 : Math.round(this.clock() - this.start);
  }
}

/**
 * Plays a trace back on the app's simulated clock.
 *
 * Each recorded request has its answer: the first later event with the same charId whose id answers that
 * kind of request (and, for connect, the 100 after a 111). When the app makes a request, the first
 * unused recorded request of the same kind and charId gives its answer at once, as the simulated
 * peripheral would. All other events (notifications, disconnects and their reconnects) are unsolicited:
 * they arrive at their recorded time after the connect, as the app's clock reaches it (advance).
 *
 * A request the trace lacks, or a write with other bytes, is logged and answered as SimulatedPeripheral
 * would answer it. reconnect and close need no answer.
 */
export class ReplayPeripheral implements Peripheral {
  private readonly requests: { req: BleRequest; answers: BleEvent[]; used: boolean }[] = [];
  private readonly unsolicited: { t: number; event: BleEvent }[] = [];
  private readonly connectT: number;
  private readonly fallback = new SimulatedPeripheral();
  private host?: PeripheralHost;
  private connectNow: number | undefined;
  private next = 0;

  constructor(trace: BleTrace) {
    const entries = trace.entries;
    const answering = new Set<number>();
    /** The first unclaimed event after index `after` with `charId` and one of `ids`, now claimed. */
    const claim = (
      after: number,
      charId: number,
      ids: readonly number[],
    ): { at: number; event: BleEvent } | undefined => {
      const at = entries.findIndex(
        (e, k) =>
          k > after && !answering.has(k) && 'event' in e && e.event.charId === charId && ids.includes(e.event.eventId),
      );
      if (at < 0) return undefined;
      answering.add(at);
      return { at, event: (entries[at] as { event: BleEvent }).event };
    };
    entries.forEach((entry, i) => {
      if (!('request' in entry)) return;
      const req = entry.request;
      const answers: BleEvent[] = [];
      if (req.op in ANSWER) {
        const { done, failed } = ANSWER[req.op as AnsweredOp];
        const answer = claim(i, answerCharId(req), [done, failed]);
        if (answer) answers.push(answer.event);
        const connected =
          answer?.event.eventId === BLE_EVENT.CONNECT_DONE &&
          claim(answer.at, CONNECTION_CHAR_ID, [BLE_EVENT.CONNECTED]);
        if (connected) answers.push(connected.event);
      }
      this.requests.push({ req, answers, used: false });
    });
    entries.forEach((entry, i) => {
      if ('event' in entry && !answering.has(i)) this.unsolicited.push({ t: entry.t, event: entry.event });
    });
    const connect = entries.find((e) => 'request' in e && e.request.op === 'connect');
    this.connectT = connect?.t ?? 0;
  }

  attach(host: PeripheralHost): void {
    this.host = host;
    this.fallback.attach(host);
  }

  request(req: BleRequest): void {
    if (req.op === 'reconnect' || req.op === 'close') return;
    if (req.op === 'connect' && this.connectNow === undefined) this.connectNow = this.host!.now();
    const ch = answerCharId(req);
    const match = this.requests.find((r) => !r.used && r.req.op === req.op && answerCharId(r.req) === ch);
    if (!match) {
      this.host!.log(`${req.op} on ${ch} is not in the trace; answered as simulated`);
      this.fallback.request(req);
      return;
    }
    match.used = true;
    if (req.op === 'write' && match.req.op === 'write' && req.data.join() !== match.req.data.join()) {
      this.host!.log(
        `write on ${ch} differs from the trace ([${req.data.join(',')}], ` +
          `recorded [${match.req.data.join(',')}]); answered as simulated`,
      );
      this.fallback.request(req);
      return;
    }
    for (const e of match.answers) this.host!.emit(e);
  }

  advance(now: number): void {
    if (this.connectNow === undefined) return;
    while (this.next < this.unsolicited.length) {
      const u = this.unsolicited[this.next]!;
      if (this.connectNow + (u.t - this.connectT) > now) break;
      this.next++;
      this.host!.emit(u.event);
    }
  }
}
