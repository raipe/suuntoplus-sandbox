// A real BLE device through the Web Bluetooth API: the browser's navigator.bluetooth, or in Node a
// `Bluetooth` from the webbluetooth package (see node-bluetooth.ts). The library never imports either; the
// caller passes one in, and whoever made it decides how a device is chosen (a browser shows its chooser).
//
// Search params become one scan filter, so two params must both match (assumed for the watch too):
// types 2–7 service UUIDs, 8 name prefix, 9 complete name, 255 manufacturer data.
//
// Web Bluetooth grants access to the filter's services and the declared ones (`services`) only, so a
// service the app registers must be one of those: if not, the app gets 108 and the log says what to add.
//
// Watch behaviour assumed: connect keeps searching until a device is found (requestDevice is retried every
// retryMs); 112 means a device was found but did not connect. After a disconnect (101) the reconnect is
// retried until it works, then characteristics are looked up again and notifications that were on are
// restarted, and the app gets 100 only. Requests are carried out one at a time, in order.
//
// A device may notify before startNotifications resolves. Notifications that arrive while notifications
// are being enabled or restored are held and passed on after the answer (109, 110 or 100), so the app
// never gets a notification before it knows notifications are on.
import type { FeaPackage } from './fea.ts';
import {
  ANSWER,
  BASE_TAIL,
  BLE_EVENT,
  CONNECTION_CHAR_ID,
  uuidText,
  type AnsweredOp,
  type BleEvent,
  type BleRequest,
  type Peripheral,
  type PeripheralHost,
} from './ble.ts';

// Minimal structural types: the DOM lib has no Web Bluetooth types.
export interface BluetoothFilterLike {
  services?: string[];
  name?: string;
  namePrefix?: string;
  manufacturerData?: { companyIdentifier: number; dataPrefix?: Uint8Array }[];
}
export interface BluetoothLike {
  requestDevice(o: { filters: BluetoothFilterLike[]; optionalServices: string[] }): Promise<BluetoothDeviceLike>;
}
export interface BluetoothDeviceLike {
  id: string;
  name?: string;
  gatt?: GattServerLike;
  addEventListener(type: 'gattserverdisconnected', l: () => void): void;
}
export interface GattServerLike {
  connected: boolean;
  connect(): Promise<GattServerLike>;
  disconnect(): void;
  getPrimaryService(uuid: string): Promise<{ getCharacteristic(uuid: string): Promise<CharacteristicLike> }>;
}
export interface CharacteristicLike {
  value?: DataView;
  readValue(): Promise<DataView>;
  writeValue(v: Uint8Array): Promise<void>;
  startNotifications(): Promise<unknown>;
  addEventListener(type: 'characteristicvaluechanged', l: () => void): void;
}

/** The scan filter for the app's search params. */
export function searchFilter(search: number[][]): BluetoothFilterLike {
  const f: BluetoothFilterLike = {};
  for (const p of search) {
    const [type, ...bytes] = p;
    if (type === undefined) continue;
    if (type >= 2 && type <= 7) {
      const size = type <= 3 ? 2 : type <= 5 ? 4 : 16;
      for (let i = 0; i + size <= bytes.length; i += size) (f.services ??= []).push(uuidText(bytes.slice(i, i + size)));
    } else if (type === 8) {
      f.namePrefix = String.fromCharCode(...bytes);
    } else if (type === 9) {
      f.name = String.fromCharCode(...bytes);
    } else if (type === 255 && bytes.length >= 2) {
      const entry: { companyIdentifier: number; dataPrefix?: Uint8Array } = {
        companyIdentifier: bytes[0]! | (bytes[1]! << 8),
      };
      if (bytes.length > 2) entry.dataPrefix = Uint8Array.from(bytes.slice(2));
      (f.manufacturerData ??= []).push(entry);
    }
  }
  return f;
}

/** A service UUID as typed by a user: 4 or 8 hex digits (with or without 0x), or a full UUID; else undefined. */
export function serviceUuid(text: string): string | undefined {
  const t = text.trim().toLowerCase().replace(/^0x/, '');
  if (/^[0-9a-f]{4}$|^[0-9a-f]{8}$/.test(t)) return t.padStart(8, '0') + BASE_TAIL;
  if (/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/.test(t)) return t;
  return undefined;
}

const NUMBER = String.raw`(?:0[xX][0-9a-fA-F]+|\d+)`;
const UUID_LITERAL = new RegExp(String.raw`\[\s*${NUMBER}(?:\s*,\s*${NUMBER}){15}\s*\]`, 'g');

/** UUIDs the app may register: 16-number array literals in main.js, ext files and templates. */
export function findUuidCandidates(pkg: FeaPackage): string[] {
  const found = new Set<string>();
  const decoder = new TextDecoder();
  for (const [name, bytes] of pkg.files) {
    if (!/^(main\.js|ext.*\.js|.*\.xml)$/.test(name)) continue;
    for (const m of decoder.decode(bytes).matchAll(UUID_LITERAL)) {
      const nums = m[0].slice(1, -1).split(',').map((n) => Number(n.trim()));
      if (nums.every((n) => n >= 0 && n <= 255)) found.add(uuidText(nums));
    }
  }
  return [...found];
}

export interface WebBluetoothOptions {
  /** Services the app may register, besides those in its search params. */
  services: string[];
  /** Retry interval for searching and reconnecting. Default 3000. */
  retryMs?: number;
  /** Default: setTimeout. */
  setTimer?: (f: () => void, ms: number) => void;
  /** Called when a device is found, before connecting to it. */
  onDevice?: (device: { name?: string; id: string }) => void;
}

const bytesOf = (v: DataView): number[] => Array.from(new Uint8Array(v.buffer, v.byteOffset, v.byteLength));

export class WebBluetoothPeripheral implements Peripheral {
  private readonly bluetooth: BluetoothLike;
  private readonly services: Set<string>;
  private readonly retryMs: number;
  private readonly setTimer: (f: () => void, ms: number) => void;
  private readonly onDevice: ((device: { name?: string; id: string }) => void) | undefined;
  private host?: PeripheralHost;
  private dev?: BluetoothDeviceLike;
  private server?: GattServerLike;
  private readonly chars = new Map<number, { service: string; characteristic: string; ch?: CharacteristicLike }>();
  private readonly notifying = new Set<number>();
  /** Characteristic objects that already have our listener. */
  private readonly listening = new WeakSet<CharacteristicLike>();
  /** Notifications held while notifications are being enabled or restored; undefined when not holding. */
  private held: BleEvent[] | undefined;
  private queue: Promise<void> = Promise.resolve();
  private closed = false;

  constructor(bluetooth: BluetoothLike, options: WebBluetoothOptions) {
    this.bluetooth = bluetooth;
    this.services = new Set(options.services.map((s) => s.toLowerCase()));
    this.retryMs = options.retryMs ?? 3000;
    this.setTimer = options.setTimer ?? ((f, ms) => setTimeout(f, ms));
    this.onDevice = options.onDevice;
  }

  /** The device connected to, once one is found. */
  get device(): { name?: string; id: string } | undefined {
    if (!this.dev) return undefined;
    return this.dev.name === undefined ? { id: this.dev.id } : { name: this.dev.name, id: this.dev.id };
  }

  attach(host: PeripheralHost): void {
    this.host = host;
  }

  request(req: BleRequest): void {
    if (req.op === 'close') {
      this.close();
      return;
    }
    this.queue = this.queue
      .then(() => (this.closed ? undefined : this.run(req)))
      .catch((e) => this.host?.log(`BLE: ${String(e)}`))
      .finally(() => {
        if (this.closed) this.disconnectGatt();
      });
  }

  private async run(req: Exclude<BleRequest, { op: 'close' }>): Promise<void> {
    switch (req.op) {
      case 'connect':
        return this.connect(req.search);
      case 'reconnect':
        return this.holdingNotifications(() => this.reconnect());
      case 'register':
        return this.register(req.charId, req.service.toLowerCase(), req.characteristic.toLowerCase());
      case 'enableNotifications':
        return this.holdingNotifications(() =>
          this.onCharacteristic(req.op, req.charId, async (ch) => {
            await this.startNotifications(req.charId, ch);
            this.notifying.add(req.charId);
          }),
        );
      case 'read':
        return this.onCharacteristic(req.op, req.charId, async (ch) => bytesOf(await ch.readValue()));
      case 'write':
        return this.onCharacteristic(req.op, req.charId, (ch) => ch.writeValue(Uint8Array.from(req.data)));
    }
  }

  /** Runs `action` on charId's characteristic: op's done event (with the bytes it returns), or failed. */
  private async onCharacteristic(
    op: AnsweredOp,
    charId: number,
    action: (ch: CharacteristicLike) => Promise<number[] | void>,
  ): Promise<void> {
    try {
      const ch = this.chars.get(charId)?.ch;
      if (!ch) throw new Error('not registered');
      const data = await action(ch);
      this.emit(charId, ANSWER[op].done, data ?? undefined);
    } catch {
      this.emit(charId, ANSWER[op].failed);
    }
  }

  private async connect(search: number[][]): Promise<void> {
    const filter = searchFilter(search);
    for (const s of filter.services ?? []) this.services.add(s);
    const optionalServices = [...this.services].filter((s) => !filter.services?.includes(s));
    this.chars.clear();
    this.notifying.clear();
    let lastError = '';
    while (!this.dev && !this.closed) {
      try {
        this.dev = await this.bluetooth.requestDevice({ filters: [filter], optionalServices });
        this.dev.addEventListener('gattserverdisconnected', () => this.onDisconnected());
      } catch (e) {
        const text = String(e);
        if (!/no devices found/.test(text) && text !== lastError) this.host?.log(`searching: ${text}`);
        lastError = text;
        await this.wait();
      }
    }
    if (!this.dev || this.closed) return;
    this.onDevice?.(this.device!);
    try {
      this.server = await this.dev.gatt!.connect();
    } catch (e) {
      this.host?.log(`connecting: ${String(e)}`);
      this.emit(CONNECTION_CHAR_ID, BLE_EVENT.CONNECT_FAILED);
      return;
    }
    this.emit(CONNECTION_CHAR_ID, BLE_EVENT.CONNECT_DONE);
    this.emit(CONNECTION_CHAR_ID, BLE_EVENT.CONNECTED);
  }

  private async register(charId: number, service: string, characteristic: string): Promise<void> {
    if (!this.services.has(service)) {
      this.host?.log(`service ${service} is not declared; add it with --ble-service`);
      this.emit(charId, BLE_EVENT.UUID_REGISTER_FAILED);
      return;
    }
    const entry: { service: string; characteristic: string; ch?: CharacteristicLike } = { service, characteristic };
    try {
      entry.ch = await this.lookUp(service, characteristic);
      this.chars.set(charId, entry);
      this.emit(charId, BLE_EVENT.UUID_REGISTERED);
    } catch {
      this.emit(charId, BLE_EVENT.UUID_REGISTER_FAILED);
    }
  }

  private async lookUp(service: string, characteristic: string): Promise<CharacteristicLike> {
    if (!this.server) throw new Error('not connected');
    return (await this.server.getPrimaryService(service)).getCharacteristic(characteristic);
  }

  private async startNotifications(charId: number, ch: CharacteristicLike): Promise<void> {
    if (!this.listening.has(ch)) {
      this.listening.add(ch);
      ch.addEventListener('characteristicvaluechanged', () => {
        if (!ch.value || this.chars.get(charId)?.ch !== ch) return;
        const e: BleEvent = { charId, eventId: BLE_EVENT.NOTIFICATION, data: bytesOf(ch.value) };
        if (this.held) this.held.push(e);
        else this.emit(e.charId, e.eventId, e.data);
      });
    }
    await ch.startNotifications();
  }

  /** Runs `action`, holding notifications that arrive meanwhile, then passes them on in order. */
  private async holdingNotifications(action: () => Promise<void>): Promise<void> {
    this.held = [];
    try {
      await action();
    } finally {
      const held = this.held;
      this.held = undefined;
      for (const e of held) this.emit(e.charId, e.eventId, e.data);
    }
  }

  private onDisconnected(): void {
    if (this.closed || !this.server) return;
    this.server = undefined;
    this.emit(CONNECTION_CHAR_ID, BLE_EVENT.DISCONNECTED);
  }

  private async reconnect(): Promise<void> {
    while (!this.closed && this.dev) {
      try {
        this.server = await this.dev.gatt!.connect();
        for (const [charId, entry] of this.chars) {
          entry.ch = await this.lookUp(entry.service, entry.characteristic);
          if (this.notifying.has(charId)) await this.startNotifications(charId, entry.ch);
        }
        this.emit(CONNECTION_CHAR_ID, BLE_EVENT.CONNECTED);
        return;
      } catch {
        this.server = undefined;
        await this.wait();
      }
    }
  }

  private close(): void {
    if (this.closed) return;
    this.closed = true;
    this.disconnectGatt();
  }

  private disconnectGatt(): void {
    if (this.dev?.gatt?.connected) this.dev.gatt.disconnect();
  }

  private wait(): Promise<void> {
    return new Promise((resolve) => {
      this.setTimer(resolve, this.retryMs);
    });
  }

  private emit(charId: number, eventId: number, data?: number[]): void {
    if (this.closed) return;
    const e: BleEvent = data ? { charId, eventId, data } : { charId, eventId };
    this.host?.emit(e);
  }
}
