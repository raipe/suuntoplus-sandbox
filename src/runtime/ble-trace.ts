// BLE traces: what passed between an app and its peripheral, with times, for replaying later.
//
// RecordingPeripheral wraps a peripheral (normally a real device) and records every request it passes on
// and every event the device sends, in order, with `t` in ms since the connect request. close is not
// recorded.
import type { BleEvent, BleRequest, Peripheral, PeripheralHost } from './ble.ts';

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
    if (req.op === 'connect' && this.start === undefined) {
      this.start = this.clock();
      this.recorded = new Date().toISOString();
    }
    if (req.op !== 'close') this.entries.push({ t: this.time(), request: req });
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
