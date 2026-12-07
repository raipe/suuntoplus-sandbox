// BLE: the watch's appConn object, with one simulated peripheral that is always in range and answers
// every request at once.
//
// As on the watch, appConn calls return before their result: the result is an event for the handler given
// to connect, `handler(charId, eventId, data)`, run after the current script. A connection goes
// 111 CONNECT_DONE, 100 CONNECTED; regUuid answers 107, enaCharNotf 109, writeChar 104, and readChar 102
// with the characteristic's value (the last bytes notified on it) or 103 if it has none. The test drives
// notifications (106) with App.ble.notify.
//
// Errors are thrown as on the watch, "Duktape BLE API err N": 3 no such connection, 5 invalid parameters,
// 6 characteristic already registered, 7 characteristic not registered.
//
// Assumed: `enabledZappId` is 0. Not simulated: disconnects and reconnects, failing
// connections, search parameters (any search finds the peripheral), more than one connection.
import { JsRef, type JsValue } from '../engine/engine.ts';

const BLE_EVENT = {
  CONNECTED: 100,
  READ_DONE: 102,
  READ_FAILED: 103,
  WRITE_DONE: 104,
  NOTIFICATION: 106,
  UUID_REGISTERED: 107,
  CONFIG_DONE: 109,
  CONNECT_DONE: 111,
} as const;

const MAX_WRITE = 20;
/** charId of connection events (111, 100). */
const CONNECTION_CHAR_ID = -1;

class BleError extends Error {
  constructor(code: number) {
    super(`Duktape BLE API err ${code}`);
  }
}

/** Runs `handler(...args)` after the current script. */
export type BleEmit = (handler: JsRef, args: JsValue[]) => void;

/** The simulated peripheral, and what the app did with it. */
export class Ble {
  /** Writes the app made, in order. */
  readonly writes: { charId: number; data: number[] }[] = [];
  private connection: { id: number; handler: JsRef } | undefined;
  private nextId = 1;
  private readonly registered = new Set<number>();
  private readonly enabled = new Set<number>();
  private readonly values = new Map<number, Uint8Array>();

  private readonly emit: BleEmit;

  constructor(emit: BleEmit) {
    this.emit = emit;
  }

  /** Whether the app has enabled notifications of `charId`. */
  notifying(charId: number): boolean {
    return this.enabled.has(charId);
  }

  /**
   * The peripheral notifies `bytes` on `charId`: the app's handler gets 106 NOTIFICATION. Returns false,
   * and delivers nothing, if the app has not enabled notifications of `charId`.
   */
  notify(charId: number, bytes: ArrayLike<number>): boolean {
    const data = Uint8Array.from(bytes);
    this.values.set(charId, data);
    if (!this.connection || !this.enabled.has(charId)) return false;
    this.event(this.connection.handler, charId, BLE_EVENT.NOTIFICATION, data);
    return true;
  }

  // ---- appConn ----

  connect(handler: JsValue): number {
    if (!(handler instanceof JsRef)) throw new BleError(5);
    if (this.connection) {
      handler.release();
      throw new BleError(1);
    }
    this.connection = { id: this.nextId++, handler };
    this.event(handler, CONNECTION_CHAR_ID, BLE_EVENT.CONNECT_DONE);
    this.event(handler, CONNECTION_CHAR_ID, BLE_EVENT.CONNECTED);
    return this.connection.id;
  }

  regUuid(id: JsValue, charId: JsValue, service: JsValue, characteristic: JsValue): void {
    const h = this.find(id);
    const ch = this.charId(charId);
    if (!isUuid(service) || !isUuid(characteristic)) throw new BleError(5);
    if (this.registered.has(ch)) throw new BleError(6);
    this.registered.add(ch);
    this.event(h, ch, BLE_EVENT.UUID_REGISTERED);
  }

  enaCharNotf(id: JsValue, charId: JsValue): void {
    const h = this.find(id);
    const ch = this.mapped(charId);
    this.enabled.add(ch);
    this.event(h, ch, BLE_EVENT.CONFIG_DONE);
  }

  readChar(id: JsValue, charId: JsValue): void {
    const h = this.find(id);
    const ch = this.mapped(charId);
    const value = this.values.get(ch);
    if (value) this.event(h, ch, BLE_EVENT.READ_DONE, value);
    else this.event(h, ch, BLE_EVENT.READ_FAILED);
  }

  writeChar(id: JsValue, charId: JsValue, data: JsValue): void {
    const h = this.find(id);
    const ch = this.mapped(charId);
    const bytes = data instanceof Uint8Array ? Array.from(data) : Array.isArray(data) ? data.map(Number) : undefined;
    if (!bytes || bytes.length > MAX_WRITE) throw new BleError(5);
    this.writes.push({ charId: ch, data: bytes });
    this.event(h, ch, BLE_EVENT.WRITE_DONE);
  }

  /** Runs `handler(charId, eventId[, data])` after the current script; events without data get none. */
  private event(handler: JsRef, charId: number, eventId: number, data?: Uint8Array): void {
    this.emit(handler, data ? [charId, eventId, data] : [charId, eventId]);
  }

  /** The handler of connection `id`. */
  private find(id: JsValue): JsRef {
    if (!this.connection || id !== this.connection.id) throw new BleError(3);
    return this.connection.handler;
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

function isUuid(v: JsValue): boolean {
  return (Array.isArray(v) || v instanceof Uint8Array) && v.length === 16;
}
