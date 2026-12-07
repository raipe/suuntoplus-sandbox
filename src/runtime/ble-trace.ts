// BLE traces: what passed between an app and its peripheral, with times, for replaying later.
//
// RecordingPeripheral wraps a peripheral (normally a real device) and records every request it passes on
// and every event the device sends, in order, with `t` in ms since the connect request. close is not
// recorded. ReplayPeripheral plays a trace back (see below).
import { BLE_EVENT, CONNECTION_CHAR_ID, type BleEvent, type BleRequest, type Peripheral, type PeripheralHost } from './ble.ts';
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
    const t: BleTrace = { format: 'suuntoplus-ble-trace', version: 1, recorded: this.recorded, entries: [...this.entries] };
    if (this.app !== undefined) t.app = this.app;
    if (this.device) t.device = this.device;
    return t;
  }

  private time(): number {
    return this.start === undefined ? 0 : Math.round(this.clock() - this.start);
  }
}

/** Event ids that answer a request, by op. */
const ANSWERS: Partial<Record<BleRequest['op'], readonly number[]>> = {
  connect: [BLE_EVENT.CONNECT_DONE, BLE_EVENT.CONNECT_FAILED],
  register: [BLE_EVENT.UUID_REGISTERED, BLE_EVENT.UUID_REGISTER_FAILED],
  enableNotifications: [BLE_EVENT.CONFIG_DONE, BLE_EVENT.CONFIG_FAILED],
  read: [BLE_EVENT.READ_DONE, BLE_EVENT.READ_FAILED],
  write: [BLE_EVENT.WRITE_DONE, BLE_EVENT.WRITE_FAILED],
};

const charIdOf = (req: BleRequest): number => ('charId' in req ? req.charId : CONNECTION_CHAR_ID);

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
    entries.forEach((entry, i) => {
      if (!('request' in entry)) return;
      const req = entry.request;
      const ids = ANSWERS[req.op];
      const answers: BleEvent[] = [];
      if (ids) {
        const ch = charIdOf(req);
        const j = entries.findIndex((e, k) => k > i && !answering.has(k) && 'event' in e && e.event.charId === ch && ids.includes(e.event.eventId));
        if (j >= 0) {
          answering.add(j);
          const answer = (entries[j] as { event: BleEvent }).event;
          answers.push(answer);
          if (req.op === 'connect' && answer.eventId === BLE_EVENT.CONNECT_DONE) {
            const k = entries.findIndex((e, m) => m > j && !answering.has(m) && 'event' in e && e.event.charId === CONNECTION_CHAR_ID && e.event.eventId === BLE_EVENT.CONNECTED);
            if (k >= 0) {
              answering.add(k);
              answers.push((entries[k] as { event: BleEvent }).event);
            }
          }
        }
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
    const ch = charIdOf(req);
    const match = this.requests.find((r) => !r.used && r.req.op === req.op && charIdOf(r.req) === ch);
    if (!match) {
      this.host!.log(`${req.op} on ${ch} is not in the trace; answered as simulated`);
      this.fallback.request(req);
      return;
    }
    match.used = true;
    if (req.op === 'write' && match.req.op === 'write' && req.data.join() !== match.req.data.join()) {
      this.host!.log(`write on ${ch} differs from the trace ([${req.data.join(',')}], recorded [${match.req.data.join(',')}]); answered as simulated`);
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
