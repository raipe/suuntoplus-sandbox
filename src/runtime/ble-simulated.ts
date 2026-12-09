// The simulated peripheral: always in range, answers every request at once.
//
// A connection goes 111 CONNECT_DONE, 100 CONNECTED; register answers 107, enableNotifications 109,
// write 104, and read 102 with the characteristic's value (the last bytes notified on it) or 103 if it has
// none. notify() sends notifications (106), disconnect() and comeBack() disconnects (101), and failNext()
// failures (112, 108, 110, 103, 105). connected and characteristics() show what the app has set up. Answers
// are emitted inside request(); Ble delivers them after the calling script, as the watch does.
import { BLE_EVENT, CONNECTION_CHAR_ID, type BleRequest, type Peripheral, type PeripheralHost } from './ble.ts';

/** A characteristic the app registered, as the simulated peripheral sees it. UUIDs are text, big-endian. */
export interface SimulatedCharacteristic {
  charId: number;
  service: string;
  characteristic: string;
  /** Whether the app has enabled notifications. */
  notifying: boolean;
  /** The last bytes notified, which a read returns. */
  value?: number[];
}

type FailingOp = 'connect' | 'register' | 'enableNotifications' | 'read' | 'write';
const FAILURE: Record<FailingOp, number> = {
  connect: BLE_EVENT.CONNECT_FAILED,
  register: BLE_EVENT.UUID_REGISTER_FAILED,
  enableNotifications: BLE_EVENT.CONFIG_FAILED,
  read: BLE_EVENT.READ_FAILED,
  write: BLE_EVENT.WRITE_FAILED,
};

export class SimulatedPeripheral implements Peripheral {
  /** Writes the app made, in order. */
  readonly writes: { charId: number; data: number[] }[] = [];
  private host?: PeripheralHost;
  private linked = false;
  private stayAway = false;
  private waiting = false;
  private readonly failing = new Set<FailingOp>();
  private readonly enabled = new Set<number>();
  private readonly values = new Map<number, number[]>();
  private readonly registered = new Map<number, { service: string; characteristic: string }>();

  attach(host: PeripheralHost): void {
    this.host = host;
  }

  /** Whether the app is connected: from CONNECTED until a disconnect or close. */
  get connected(): boolean {
    return this.linked;
  }

  /**
   * The characteristics the app registered on this connection, by charId, in the order registered. A new
   * connect starts with none; registrations survive a reconnect.
   */
  characteristics(): SimulatedCharacteristic[] {
    return [...this.registered].map(([charId, uuids]) => {
      const value = this.values.get(charId);
      const c: SimulatedCharacteristic = { charId, ...uuids, notifying: this.enabled.has(charId) };
      if (value) c.value = [...value];
      return c;
    });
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
    const data = Array.from(bytes, Number);
    this.values.set(charId, data);
    if (!this.linked || !this.enabled.has(charId)) return false;
    this.emit(charId, BLE_EVENT.NOTIFICATION, data);
    return true;
  }

  /** The device goes out of range: 101. It is back at once when the app reconnects, unless `stayAway`. */
  disconnect(options: { stayAway?: boolean } = {}): void {
    if (!this.linked) return;
    this.linked = false;
    this.stayAway = options.stayAway ?? false;
    this.emit(CONNECTION_CHAR_ID, BLE_EVENT.DISCONNECTED);
  }

  /** The device is back in range: a waiting reconnect gets 100. */
  comeBack(): void {
    this.stayAway = false;
    if (this.waiting) this.reconnected();
  }

  /** The next request of this kind fails: 112, 108, 110, 103 or 105. */
  failNext(op: FailingOp): void {
    this.failing.add(op);
  }

  request(req: BleRequest): void {
    if (req.op !== 'reconnect' && req.op !== 'close' && this.failing.delete(req.op)) {
      this.emit(req.op === 'connect' ? CONNECTION_CHAR_ID : req.charId, FAILURE[req.op]);
      return;
    }
    switch (req.op) {
      case 'connect':
        this.registered.clear();
        this.enabled.clear();
        this.linked = true;
        this.emit(CONNECTION_CHAR_ID, BLE_EVENT.CONNECT_DONE);
        this.emit(CONNECTION_CHAR_ID, BLE_EVENT.CONNECTED);
        break;
      case 'register':
        this.registered.set(req.charId, { service: req.service, characteristic: req.characteristic });
        this.emit(req.charId, BLE_EVENT.UUID_REGISTERED);
        break;
      case 'enableNotifications':
        this.enabled.add(req.charId);
        this.emit(req.charId, BLE_EVENT.CONFIG_DONE);
        break;
      case 'read': {
        const value = this.values.get(req.charId);
        if (value) this.emit(req.charId, BLE_EVENT.READ_DONE, value);
        else this.emit(req.charId, BLE_EVENT.READ_FAILED);
        break;
      }
      case 'write':
        this.writes.push({ charId: req.charId, data: req.data });
        this.emit(req.charId, BLE_EVENT.WRITE_DONE);
        break;
      case 'reconnect':
        if (this.stayAway) this.waiting = true;
        else this.reconnected();
        break;
      case 'close':
        this.linked = false;
        break;
    }
  }

  private reconnected(): void {
    this.waiting = false;
    this.linked = true;
    this.emit(CONNECTION_CHAR_ID, BLE_EVENT.CONNECTED);
  }

  private emit(charId: number, eventId: number, data?: number[]): void {
    this.host?.emit(data ? { charId, eventId, data } : { charId, eventId });
  }
}
