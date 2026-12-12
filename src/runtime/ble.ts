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
// Events, beyond passing them on: 101 DISCONNECTED makes Ble ask the peripheral to reconnect (the watch
// reconnects by itself); 112 CONNECT_FAILED ends the connection, so its id is no longer valid and the app may
// connect again; 108 undoes the registration; 109 enables notifications on the charId, and a 106 on a charId
// without it is dropped and logged. Notifications longer than 124 bytes (MTU 127 − 3) are delivered and
// logged: a watch would not get them like that. After close() (the app is unloaded) events are ignored.
// Assumed: registrations and enabled notifications survive a reconnect on the app's side.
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
/** Longest notification a watch gets: MTU 127 − 3. */
const MAX_NOTIFICATION = 124;

/** What the app asked for, as the peripheral gets it. UUIDs are text, big-endian. */
export type BleRequest =
  | { op: 'connect'; search: number[][] }
  | { op: 'reconnect' }
  | { op: 'register'; charId: number; service: string; characteristic: string }
  | { op: 'enableNotifications'; charId: number }
  | { op: 'read'; charId: number }
  | { op: 'write'; charId: number; data: number[] }
  | { op: 'close' };

/** The events that answer each kind of request: on success and on failure. */
export const ANSWER = {
  connect: { done: BLE_EVENT.CONNECT_DONE, failed: BLE_EVENT.CONNECT_FAILED },
  register: { done: BLE_EVENT.UUID_REGISTERED, failed: BLE_EVENT.UUID_REGISTER_FAILED },
  enableNotifications: { done: BLE_EVENT.CONFIG_DONE, failed: BLE_EVENT.CONFIG_FAILED },
  read: { done: BLE_EVENT.READ_DONE, failed: BLE_EVENT.READ_FAILED },
  write: { done: BLE_EVENT.WRITE_DONE, failed: BLE_EVENT.WRITE_FAILED },
} as const;
export type AnsweredOp = keyof typeof ANSWER;

/** The charId a request is answered on. */
export const answerCharId = (req: BleRequest): number => ('charId' in req ? req.charId : CONNECTION_CHAR_ID);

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
export const BASE_TAIL = '-0000-1000-8000-00805f9b34fb';

/** A UUID as text from its little-endian bytes: 2 or 4 bytes (in the Bluetooth base UUID) or 16. */
export function uuidText(le: ArrayLike<number>): string {
  const hex = Array.from(le, (b) => (b & 0xff).toString(16).padStart(2, '0')).reverse().join('');
  if (le.length === 2 || le.length === 4) return hex.padStart(8, '0') + BASE_TAIL;
  if (le.length !== 16) throw new Error(`a UUID has 2, 4 or 16 bytes, not ${le.length}`);
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
}

/** appConn as the watch has it, on top of a peripheral. */
export class Ble {
  private connection: { id: number; handler: JsRef; registered: Set<number>; enabled: Set<number> } | undefined;
  private nextId = 1;
  private readonly peripheral: Peripheral;
  private readonly emitFn: BleEmit;
  private readonly log: (text: string) => void;
  private closed = false;

  constructor(peripheral: Peripheral, emit: BleEmit, now: () => number, log: (text: string) => void) {
    this.peripheral = peripheral;
    this.emitFn = emit;
    this.log = log;
    peripheral.attach({ emit: (e) => this.onEvent(e), now, log });
  }

  /** The app's clock moved to `now`. */
  advance(now: number): void {
    this.peripheral.advance?.(now);
  }

  /** The app is unloaded: the peripheral closes, and later events are ignored. */
  close(): void {
    if (this.closed) return;
    this.closed = true;
    if (this.connection) this.peripheral.request({ op: 'close' });
  }

  // ---- appConn ----

  connect(handler: JsValue, search: JsValue[] = []): number {
    if (!(handler instanceof JsRef)) throw new BleError(5);
    if (this.connection) {
      handler.release();
      throw new BleError(1);
    }
    const id = this.nextId++;
    this.connection = { id, handler, registered: new Set(), enabled: new Set() };
    const params = search
      .filter((s) => Array.isArray(s) || s instanceof Uint8Array)
      .map((s) => Array.from(s as ArrayLike<number>, Number));
    this.peripheral.request({ op: 'connect', search: params }); // may answer at once, even 112
    return id;
  }

  regUuid(id: JsValue, charId: JsValue, service: JsValue, characteristic: JsValue): void {
    const { registered } = this.find(id);
    const ch = this.charId(charId);
    if (!isUuid(service) || !isUuid(characteristic)) throw new BleError(5);
    if (registered.has(ch)) throw new BleError(6);
    registered.add(ch);
    this.peripheral.request({
      op: 'register',
      charId: ch,
      service: uuidText(service),
      characteristic: uuidText(characteristic),
    });
  }

  enaCharNotf(id: JsValue, charId: JsValue): void {
    this.peripheral.request({ op: 'enableNotifications', charId: this.mapped(id, charId) });
  }

  readChar(id: JsValue, charId: JsValue): void {
    this.peripheral.request({ op: 'read', charId: this.mapped(id, charId) });
  }

  writeChar(id: JsValue, charId: JsValue, data: JsValue): void {
    const ch = this.mapped(id, charId);
    const bytes = data instanceof Uint8Array ? Array.from(data) : Array.isArray(data) ? data.map(Number) : undefined;
    if (!bytes || bytes.length > MAX_WRITE) throw new BleError(5);
    this.peripheral.request({ op: 'write', charId: ch, data: bytes });
  }

  // ---- events ----

  private onEvent(e: BleEvent): void {
    const c = this.connection;
    if (!c || this.closed) return;
    switch (e.eventId) {
      case BLE_EVENT.CONFIG_DONE:
        c.enabled.add(e.charId);
        break;
      case BLE_EVENT.UUID_REGISTER_FAILED:
        c.registered.delete(e.charId);
        break;
      case BLE_EVENT.NOTIFICATION:
        if (!c.enabled.has(e.charId)) {
          this.log(`notification on ${e.charId}, which the app has not enabled: dropped`);
          return;
        }
        if ((e.data?.length ?? 0) > MAX_NOTIFICATION) {
          this.log(`notification of ${e.data!.length} bytes on ${e.charId}: a watch gets at most ${MAX_NOTIFICATION}`);
        }
        break;
      case BLE_EVENT.CONNECT_FAILED:
        this.connection = undefined;
        break;
    }
    const data = e.data ? Uint8Array.from(e.data) : undefined;
    this.emitFn(c.handler, data ? [e.charId, e.eventId, data] : [e.charId, e.eventId]);
    if (e.eventId === BLE_EVENT.DISCONNECTED) this.peripheral.request({ op: 'reconnect' });
  }

  /** The connection with `id`; throws if there is none. */
  private find(id: JsValue): NonNullable<Ble['connection']> {
    if (!this.connection || id !== this.connection.id) throw new BleError(3);
    return this.connection;
  }

  private charId(charId: JsValue): number {
    if (typeof charId !== 'number') throw new BleError(5);
    return charId;
  }

  private mapped(id: JsValue, charId: JsValue): number {
    const { registered } = this.find(id);
    const ch = this.charId(charId);
    if (!registered.has(ch)) throw new BleError(7);
    return ch;
  }
}

function isUuid(v: JsValue): v is number[] | Uint8Array {
  return (Array.isArray(v) || v instanceof Uint8Array) && v.length === 16;
}
