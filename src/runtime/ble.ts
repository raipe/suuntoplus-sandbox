// BLE: the watch's appConn object. Ble applies the watch's rules; a Peripheral answers.
//
// As on the watch, appConn calls return before their result: the result is an event for the handler given
// to connect, `handler(charId, eventId, data)`, run after the current script (or at once, if the event
// comes from outside any script, such as a real device). Ble keeps what is the watch's: the connection id,
// the charId map, argument checks and errors, and how the handler is called. It turns each appConn call
// into a BleRequest for the peripheral, and each BleEvent from the peripheral into a handler call.
//
// Peripherals: SimulatedPeripheral (ble-simulated.ts, the default), and others that implement Peripheral.
// Requests and events are plain data, so that a peripheral could sit on the other side of a message channel.
//
// Errors are thrown as on the watch, "Duktape BLE API err N": 1 already connected, 3 no such connection,
// 5 invalid parameters, 6 characteristic already registered, 7 characteristic not registered.
//
// Assumed: `enabledZappId` is 0. Search parameters are passed on as they are; any array or Uint8Array
// argument after the handler is one.
import { JsRef, type JsValue } from '../engine/engine.ts';

export const BLE_EVENT = {
  CONNECTED: 100,
  DISCONNECTED: 101,
  READ_DONE: 102,
  READ_FAILED: 103,
  WRITE_DONE: 104,
  WRITE_FAILED: 105,
  NOTIFICATION: 106,
  UUID_REGISTERED: 107,
  UUID_REGISTER_FAILED: 108,
  CONFIG_DONE: 109,
  CONFIG_FAILED: 110,
  CONNECT_DONE: 111,
  CONNECT_FAILED: 112,
} as const;

/** charId of connection events (100, 101, 111, 112). */
export const CONNECTION_CHAR_ID = -1;
const MAX_WRITE = 20;

/** What the app asked for, as the peripheral gets it. UUIDs are text, big-endian. */
export type BleRequest =
  | { op: 'connect'; search: number[][] }
  | { op: 'reconnect' }
  | { op: 'register'; charId: number; service: string; characteristic: string }
  | { op: 'enableNotifications'; charId: number }
  | { op: 'read'; charId: number }
  | { op: 'write'; charId: number; data: number[] }
  | { op: 'close' };

/** An event for the app's handler. */
export interface BleEvent {
  charId: number;
  eventId: number;
  data?: number[];
}

/** What Ble gives a peripheral. */
export interface PeripheralHost {
  /** Delivers an event to the app (after the current script, if one runs). */
  emit(e: BleEvent): void;
  /** The app's simulated time in ms. */
  now(): number;
  /** Logs a line of kind 'ble'. */
  log(text: string): void;
}

/** The device behind appConn. Results of requests come back as events through the host. */
export interface Peripheral {
  attach(host: PeripheralHost): void;
  request(req: BleRequest): void;
  /** The app's clock moved to `now` (ms): deliver what is due by then. */
  advance?(now: number): void;
}

class BleError extends Error {
  constructor(code: number) {
    super(`Duktape BLE API err ${code}`);
  }
}

/** Runs `handler(...args)` after the current script, or at once if none runs. */
export type BleEmit = (handler: JsRef, args: JsValue[]) => void;

/** Bluetooth base UUID, for 16- and 32-bit UUIDs. */
const BASE_TAIL = '-0000-1000-8000-00805f9b34fb';

/** A UUID as text from its little-endian bytes: 2 or 4 bytes (in the Bluetooth base UUID) or 16. */
export function uuidText(le: ArrayLike<number>): string {
  const hex = Array.from(le, (b) => (b & 0xff).toString(16).padStart(2, '0')).reverse().join('');
  if (le.length === 2 || le.length === 4) return hex.padStart(8, '0') + BASE_TAIL;
  if (le.length !== 16) throw new Error(`a UUID has 2, 4 or 16 bytes, not ${le.length}`);
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
}

/** appConn as the watch has it, on top of a peripheral. */
export class Ble {
  private connection: { id: number; handler: JsRef } | undefined;
  private nextId = 1;
  private readonly registered = new Set<number>();
  private readonly enabled = new Set<number>();
  private readonly peripheral: Peripheral;
  private readonly emitFn: BleEmit;

  constructor(peripheral: Peripheral, emit: BleEmit, now: () => number, log: (text: string) => void) {
    this.peripheral = peripheral;
    this.emitFn = emit;
    peripheral.attach({ emit: (e) => this.onEvent(e), now, log });
  }

  /** The app's clock moved to `now`. */
  advance(now: number): void {
    this.peripheral.advance?.(now);
  }

  // ---- appConn ----

  connect(handler: JsValue, search: JsValue[] = []): number {
    if (!(handler instanceof JsRef)) throw new BleError(5);
    if (this.connection) {
      handler.release();
      throw new BleError(1);
    }
    this.connection = { id: this.nextId++, handler };
    const params = search.filter((s) => Array.isArray(s) || s instanceof Uint8Array).map((s) => Array.from(s as ArrayLike<number>, Number));
    this.peripheral.request({ op: 'connect', search: params });
    return this.connection.id;
  }

  regUuid(id: JsValue, charId: JsValue, service: JsValue, characteristic: JsValue): void {
    this.find(id);
    const ch = this.charId(charId);
    if (!isUuid(service) || !isUuid(characteristic)) throw new BleError(5);
    if (this.registered.has(ch)) throw new BleError(6);
    this.registered.add(ch);
    this.peripheral.request({ op: 'register', charId: ch, service: uuidText(service), characteristic: uuidText(characteristic) });
  }

  enaCharNotf(id: JsValue, charId: JsValue): void {
    this.find(id);
    this.peripheral.request({ op: 'enableNotifications', charId: this.mapped(charId) });
  }

  readChar(id: JsValue, charId: JsValue): void {
    this.find(id);
    this.peripheral.request({ op: 'read', charId: this.mapped(charId) });
  }

  writeChar(id: JsValue, charId: JsValue, data: JsValue): void {
    this.find(id);
    const ch = this.mapped(charId);
    const bytes = data instanceof Uint8Array ? Array.from(data) : Array.isArray(data) ? data.map(Number) : undefined;
    if (!bytes || bytes.length > MAX_WRITE) throw new BleError(5);
    this.peripheral.request({ op: 'write', charId: ch, data: bytes });
  }

  // ---- events ----

  private onEvent(e: BleEvent): void {
    const c = this.connection;
    if (!c) return;
    if (e.eventId === BLE_EVENT.CONFIG_DONE) this.enabled.add(e.charId);
    const data = e.data ? Uint8Array.from(e.data) : undefined;
    this.emitFn(c.handler, data ? [e.charId, e.eventId, data] : [e.charId, e.eventId]);
  }

  /** Throws unless `id` is the connection's. */
  private find(id: JsValue): void {
    if (!this.connection || id !== this.connection.id) throw new BleError(3);
  }

  private charId(charId: JsValue): number {
    if (typeof charId !== 'number') throw new BleError(5);
    return charId;
  }

  private mapped(charId: JsValue): number {
    const ch = this.charId(charId);
    if (!this.registered.has(ch)) throw new BleError(7);
    return ch;
  }
}

function isUuid(v: JsValue): v is number[] | Uint8Array {
  return (Array.isArray(v) || v instanceof Uint8Array) && v.length === 16;
}
