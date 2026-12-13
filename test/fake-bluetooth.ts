// A Web Bluetooth stand-in for tests: one device with the services and characteristics it is given.
import type {
  BluetoothDeviceLike,
  BluetoothFilterLike,
  BluetoothLike,
  CharacteristicLike,
  GattServerLike,
} from '../src/index.ts';

type Listener = () => void;

const view = (bytes: number[]) => new DataView(Uint8Array.from(bytes).buffer);

class FakeCharacteristic implements CharacteristicLike {
  value?: DataView;
  readonly listeners: Listener[] = [];
  notifying = false;
  private readonly bt: FakeBluetooth;
  readonly uuid: string;
  constructor(bt: FakeBluetooth, uuid: string) {
    this.bt = bt;
    this.uuid = uuid;
  }
  async readValue(): Promise<DataView> {
    if (this.bt.failRead) throw new Error('read failed');
    return view(this.bt.values.get(this.uuid) ?? []);
  }
  async writeValue(v: Uint8Array): Promise<void> {
    if (this.bt.failWrite) throw new Error('write failed');
    this.bt.written.push({ uuid: this.uuid, data: Array.from(v) });
  }
  async startNotifications(): Promise<unknown> {
    if (this.bt.failNotifications) throw new Error('notifications failed');
    this.notifying = true;
    if (this.bt.notifyOnStart) {
      this.value = view(this.bt.notifyOnStart);
      for (const l of this.listeners) l();
    }
    return this;
  }
  addEventListener(_type: 'characteristicvaluechanged', l: Listener): void {
    this.listeners.push(l);
  }
}

class FakeGatt implements GattServerLike {
  connected = false;
  connects = 0;
  private readonly bt: FakeBluetooth;
  constructor(bt: FakeBluetooth) {
    this.bt = bt;
  }
  async connect(): Promise<GattServerLike> {
    this.connects++;
    if (this.bt.holdConnect) await new Promise<void>((r) => {
        this.bt.release = r;
      });
    if (this.bt.connectFailures > 0) {
      this.bt.connectFailures--;
      throw new Error('connect failed');
    }
    this.connected = true;
    return this;
  }
  disconnect(): void {
    if (!this.connected) return;
    this.connected = false;
    this.bt.device.fire(); // as in browsers: disconnect() also fires gattserverdisconnected
  }
  async getPrimaryService(uuid: string) {
    const chars = this.bt.services[uuid];
    if (!chars) throw new Error(`no service ${uuid}`);
    return {
      getCharacteristic: async (c: string): Promise<CharacteristicLike> => {
        if (!chars.includes(c)) throw new Error(`no characteristic ${c}`);
        const ch = new FakeCharacteristic(this.bt, c);
        this.bt.characteristics.push(ch);
        return ch;
      },
    };
  }
}

class FakeDevice implements BluetoothDeviceLike {
  readonly id = 'AA:BB';
  readonly name = 'HRM';
  readonly gatt: FakeGatt;
  private readonly listeners: Listener[] = [];
  constructor(bt: FakeBluetooth) {
    this.gatt = new FakeGatt(bt);
  }
  addEventListener(_type: 'gattserverdisconnected', l: Listener): void {
    this.listeners.push(l);
  }
  fire(): void {
    for (const l of this.listeners) l();
  }
}

export class FakeBluetooth implements BluetoothLike {
  readonly requests: { filters: BluetoothFilterLike[]; optionalServices: string[] }[] = [];
  readonly written: { uuid: string; data: number[] }[] = [];
  readonly values = new Map<string, number[]>();
  readonly characteristics: FakeCharacteristic[] = [];
  readonly device: FakeDevice;
  requestFailures = 0;
  connectFailures = 0;
  failRead = false;
  failWrite = false;
  failNotifications = false;
  /** Bytes the device notifies while startNotifications is still pending, as a real device can. */
  notifyOnStart: number[] | undefined;
  /** requestDevice or gatt.connect wait until release() is called. */
  holdRequest = false;
  holdConnect = false;
  release: () => void = () => {};
  /** requestDevice fails with this, every time. */
  scanError: Error | undefined = undefined;
  readonly services: Record<string, string[]>;
  constructor(services: Record<string, string[]>) {
    this.services = services;
    this.device = new FakeDevice(this);
  }
  async requestDevice(o: { filters: BluetoothFilterLike[]; optionalServices: string[] }): Promise<BluetoothDeviceLike> {
    this.requests.push(o);
    if (this.holdRequest) await new Promise<void>((r) => {
        this.release = r;
      });
    if (this.scanError) throw this.scanError;
    if (this.requestFailures > 0) {
      this.requestFailures--;
      // eslint-disable-next-line @typescript-eslint/only-throw-error -- webbluetooth rejects with a string
      throw 'requestDevice error: no devices found';
    }
    return this.device;
  }
  /** The device notifies `bytes` on every characteristic object of `uuid` that has notifications on. */
  notify(uuid: string, bytes: number[]): void {
    for (const ch of this.characteristics) {
      if (ch.uuid !== uuid || !ch.notifying) continue;
      ch.value = view(bytes);
      for (const l of ch.listeners) l();
    }
  }
  /** The device goes away. */
  dropConnection(): void {
    this.device.gatt.connected = false;
    this.device.fire();
  }
}

/** Lets pending promises and immediates run. */
export async function settle(): Promise<void> {
  for (let i = 0; i < 20; i++) await new Promise((r) => {
      setImmediate(r);
    });
}
