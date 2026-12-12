import {
  App,
  CALLBACKS,
  type BleEvent,
  type BleRequest,
  type CallbackName,
  type FeaPackage,
  type Manifest,
  type Peripheral,
  type PeripheralHost,
} from '../src/index.ts';

const encoder = new TextEncoder();

/** A package from a minified-style dispatcher body, for targeted tests. */
export function pkg(
  callbacks: CallbackName[],
  body: string,
  manifest: Partial<Manifest> = {},
  files: Record<string, string> = {},
): FeaPackage {
  const mask = callbacks.reduce((m, c) => m | CALLBACKS[c], 0);
  const mainJs = encoder.encode(`// ${mask}\n${body}`);
  const all = new Map(Object.entries(files).map(([k, v]) => [k, encoder.encode(v)]));
  all.set('main.js', mainJs);
  return { manifest: { name: 'test', ...manifest }, mainJs, callbacks, files: all };
}

const logOf = (app: App, kind: string) => app.log.filter((e) => e.kind === kind).map((e) => e.text);
/** The text of every trace the app logged. */
export const traces = (app: App) => logOf(app, 'trace');
/** The text of every BLE line the app logged. */
export const bleLog = (app: App) => logOf(app, 'ble');

export const SVC = '[1,2,3,4,5,6,7,8,9,10,11,12,13,14,15,16]';
/** DEVICE_APP's search params. */
export const SEARCH = [[6, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15, 16]];

// A device app: onLoad connects, onEvent 1 registers characteristic 0, onEvent 2 enables its
// notifications, onEvent 3 reads it, onEvent 4 writes _d-sized data. The handler traces every event.
export const DEVICE_APP = `var c,h=function(ch,ev,d){trace(ch+' '+ev+(d?' '+Array.prototype.join.call(d,','):''))};
return function(_e,_,_d){
if(2===_e){c=appConn.connect(enabledZappId,h,[6].concat(${SVC}));trace('id '+typeof c)}
if(16384===_e){
 if(1===_d)appConn.regUuid(c,0,${SVC},${SVC});
 if(2===_d)appConn.enaCharNotf(c,0);
 if(3===_d)appConn.readChar(c,0);
 if(_d>=4){var w=[];for(var i=4;i<_d;i++)w.push(i);appConn.writeChar(c,0,w)}
 trace('called')
}}`;

/** SVC as text: the UUID the 16 little-endian bytes stand for. */
export const SVC_TEXT = '100f0e0d-0c0b-0a09-0807-060504030201';

/** DEVICE_APP loaded with `peripheral` (default: the simulated one). */
export const loadDeviceApp = (peripheral?: Peripheral): Promise<App> =>
  App.load(pkg(['onLoad', 'onEvent'], DEVICE_APP, { type: 'device' }), peripheral ? { peripheral } : {});

/** DEVICE_APP loaded and onLoad run (it connects). */
export async function deviceAppLoaded(peripheral?: Peripheral): Promise<App> {
  const app = await loadDeviceApp(peripheral);
  app.call('onLoad');
  return app;
}

/** DEVICE_APP loaded, with characteristic 0 registered and notifying; the log is cleared. */
export async function deviceAppReady(peripheral?: Peripheral): Promise<App> {
  const app = await deviceAppLoaded(peripheral);
  app.call('onEvent', 1);
  app.call('onEvent', 2);
  app.log.length = 0;
  return app;
}

/** A peripheral that records requests and emits only what the test tells it to. */
export class FakePeripheral implements Peripheral {
  readonly requests: BleRequest[] = [];
  host?: PeripheralHost;
  attach(host: PeripheralHost): void {
    this.host = host;
  }
  request(req: BleRequest): void {
    this.requests.push(req);
  }
  emit(e: BleEvent): void {
    this.host!.emit(e);
  }
  /** Answers a connect: 111, then 100. */
  connect(): void {
    this.emit({ charId: -1, eventId: 111 });
    this.emit({ charId: -1, eventId: 100 });
  }
}
