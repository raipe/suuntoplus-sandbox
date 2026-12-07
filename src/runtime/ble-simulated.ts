// The simulated peripheral: always in range, answers every request at once.
//
// A connection goes 111 CONNECT_DONE, 100 CONNECTED; register answers 107, enableNotifications 109,
// write 104, and read 102 with the characteristic's value (the last bytes notified on it) or 103 if it has
// none. Tests drive notifications (106) with notify(). Answers are emitted inside request(); Ble delivers
// them after the calling script, as the watch does.
import { BLE_EVENT, CONNECTION_CHAR_ID, type BleRequest, type Peripheral, type PeripheralHost } from './ble.ts';

export class SimulatedPeripheral implements Peripheral {
  /** Writes the app made, in order. */
  readonly writes: { charId: number; data: number[] }[] = [];
  private host?: PeripheralHost;
  private connected = false;
  private readonly enabled = new Set<number>();
  private readonly values = new Map<number, number[]>();

  attach(host: PeripheralHost): void {
    this.host = host;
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
    if (!this.connected || !this.enabled.has(charId)) return false;
    this.emit(charId, BLE_EVENT.NOTIFICATION, data);
    return true;
  }

  request(req: BleRequest): void {
    switch (req.op) {
      case 'connect':
        this.connected = true;
        this.emit(CONNECTION_CHAR_ID, BLE_EVENT.CONNECT_DONE);
        this.emit(CONNECTION_CHAR_ID, BLE_EVENT.CONNECTED);
        break;
      case 'register':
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
      case 'close':
        break;
    }
  }

  private emit(charId: number, eventId: number, data?: number[]): void {
    this.host?.emit(data ? { charId, eventId, data } : { charId, eventId });
  }
}
