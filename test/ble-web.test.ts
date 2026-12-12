import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import {
  findUuidCandidates,
  searchFilter,
  serviceUuid,
  WebBluetoothPeripheral,
  type BleEvent,
  type BleRequest,
} from '../src/index.ts';
import { FakeBluetooth, settle } from './fake-bluetooth.ts';
import { pkg, SVC, SVC_TEXT } from './helpers.ts';

const HR = '0000180d-0000-1000-8000-00805f9b34fb';
const HR_MEASUREMENT = '00002a37-0000-1000-8000-00805f9b34fb';
const OTHER = '0000180f-0000-1000-8000-00805f9b34fb';
const CONNECT: BleRequest = { op: 'connect', search: [[3, 0x0d, 0x18]] };

/** A peripheral on a fake device with the heart rate service, and what it emitted and logged. */
function setup(options: { services?: string[] } = {}) {
  const bt = new FakeBluetooth({ [HR]: [HR_MEASUREMENT] });
  const timers: (() => void)[] = [];
  const p = new WebBluetoothPeripheral(bt, {
    services: options.services ?? [],
    retryMs: 3000,
    setTimer: (f) => timers.push(f),
  });
  const events: BleEvent[] = [];
  const logs: string[] = [];
  p.attach({ emit: (e) => events.push(e), now: () => 0, log: (t) => logs.push(t) });
  const ids = () => events.map((e) => e.eventId);
  const runTimers = async () => {
    while (timers.length) {
      timers.shift()!();
      await settle();
    }
  };
  return { bt, p, events, logs, ids, timers, runTimers };
}

/** Connected, characteristic 0 = heart rate measurement registered and notifying; events cleared. */
async function notifying() {
  const s = setup();
  s.p.request(CONNECT);
  s.p.request({ op: 'register', charId: 0, service: HR, characteristic: HR_MEASUREMENT });
  s.p.request({ op: 'enableNotifications', charId: 0 });
  await settle();
  s.events.length = 0;
  return s;
}

describe('Web Bluetooth peripheral', () => {
  it('maps search params to one filter', () => {
    assert.deepEqual(searchFilter([[3, 0x0d, 0x18]]), { services: [HR] });
    assert.deepEqual(searchFilter([[2, 0x0d, 0x18, 0x0f, 0x18]]).services, [HR, OTHER]);
    assert.deepEqual(searchFilter([[5, 0x78, 0x56, 0x34, 0x12]]), {
      services: ['12345678-0000-1000-8000-00805f9b34fb'],
    });
    assert.deepEqual(searchFilter([[7, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15, 16]]), {
      services: [SVC_TEXT],
    });
    assert.deepEqual(searchFilter([[9, 72, 82]]), { name: 'HR' });
    assert.deepEqual(searchFilter([[8, 72]]), { namePrefix: 'H' });
    assert.deepEqual(searchFilter([[255, 0x59, 0x00, 1, 2]]), {
      manufacturerData: [{ companyIdentifier: 0x59, dataPrefix: new Uint8Array([1, 2]) }],
    });
    assert.deepEqual(searchFilter([[3, 0x0d, 0x18], [9, 72, 82]]), { services: [HR], name: 'HR' });
  });

  it('connects: requestDevice with the filter and declared services, then 111 and 100', async () => {
    const s = setup({ services: [OTHER] });
    s.p.request(CONNECT);
    await settle();
    assert.deepEqual(s.bt.requests, [{ filters: [{ services: [HR] }], optionalServices: [OTHER] }]);
    assert.deepEqual(s.events, [{ charId: -1, eventId: 111 }, { charId: -1, eventId: 100 }]);
    assert.deepEqual(s.p.device, { name: 'HRM', id: 'AA:BB' });
  });

  it('tells onDevice when a device is found, before connecting', async () => {
    const bt = new FakeBluetooth({ [HR]: [HR_MEASUREMENT] });
    const found: unknown[] = [];
    const p = new WebBluetoothPeripheral(bt, {
      services: [],
      onDevice: (d) => found.push({ ...d, connected: bt.device.gatt.connected }),
    });
    p.attach({ emit: () => {}, now: () => 0, log: () => {} });
    p.request(CONNECT);
    await settle();
    assert.deepEqual(found, [{ name: 'HRM', id: 'AA:BB', connected: false }]);
  });

  it('keeps searching while no device is found', async () => {
    const s = setup();
    s.bt.requestFailures = 2;
    s.p.request(CONNECT);
    await settle();
    assert.deepEqual(s.events, []);
    await s.runTimers();
    assert.equal(s.bt.requests.length, 3);
    assert.deepEqual(s.ids(), [111, 100]);
  });

  it('answers 112 when the device does not connect, and logs why', async () => {
    const s = setup();
    s.bt.connectFailures = 1;
    s.p.request(CONNECT);
    await settle();
    assert.deepEqual(s.events, [{ charId: -1, eventId: 112 }]);
    assert.deepEqual(s.logs, ['connecting: Error: connect failed']);
  });

  it('registers, enables notifications, reads, writes and notifies', async () => {
    const s = setup();
    s.p.request(CONNECT);
    s.p.request({ op: 'register', charId: 0, service: HR, characteristic: HR_MEASUREMENT });
    s.p.request({ op: 'enableNotifications', charId: 0 });
    s.bt.values.set(HR_MEASUREMENT, [0, 60]);
    s.p.request({ op: 'read', charId: 0 });
    s.p.request({ op: 'write', charId: 0, data: [4, 5] });
    await settle();
    s.bt.notify(HR_MEASUREMENT, [0, 72]);
    assert.deepEqual(s.events.slice(2), [
      { charId: 0, eventId: 107 },
      { charId: 0, eventId: 109 },
      { charId: 0, eventId: 102, data: [0, 60] },
      { charId: 0, eventId: 104 },
      { charId: 0, eventId: 106, data: [0, 72] },
    ]);
    assert.deepEqual(s.bt.written, [{ uuid: HR_MEASUREMENT, data: [4, 5] }]);
  });

  it('answers 108 for a service not declared, and says how to declare it', async () => {
    const s = setup();
    s.p.request(CONNECT);
    s.p.request({ op: 'register', charId: 1, service: OTHER, characteristic: HR_MEASUREMENT });
    await settle();
    assert.deepEqual(s.events.at(-1), { charId: 1, eventId: 108 });
    assert.match(s.logs.join('\n'), new RegExp(`service ${OTHER} is not declared; add it with --ble-service`));
  });

  it('answers 108 for a characteristic the device lacks', async () => {
    const s = setup();
    s.p.request(CONNECT);
    s.p.request({ op: 'register', charId: 1, service: HR, characteristic: OTHER });
    await settle();
    assert.deepEqual(s.events.at(-1), { charId: 1, eventId: 108 });
  });

  it('answers 110, 103 and 105 on failures', async () => {
    const s = setup();
    s.bt.failNotifications = true;
    s.bt.failRead = true;
    s.bt.failWrite = true;
    s.p.request(CONNECT);
    s.p.request({ op: 'register', charId: 0, service: HR, characteristic: HR_MEASUREMENT });
    s.p.request({ op: 'enableNotifications', charId: 0 });
    s.p.request({ op: 'read', charId: 0 });
    s.p.request({ op: 'write', charId: 0, data: [1] });
    await settle();
    assert.deepEqual(s.ids().slice(3), [110, 103, 105]);
  });

  it('reports a disconnect, and on reconnect restores notifications without telling the app', async () => {
    const s = await notifying();
    s.bt.dropConnection();
    assert.deepEqual(s.ids(), [101]);
    s.bt.connectFailures = 1;
    s.p.request({ op: 'reconnect' });
    await settle();
    assert.deepEqual(s.ids(), [101]);
    await s.runTimers();
    assert.deepEqual(s.ids(), [101, 100]);
    s.bt.notify(HR_MEASUREMENT, [0, 90]);
    assert.deepEqual(s.events.at(-1), { charId: 0, eventId: 106, data: [0, 90] });
  });

  it('holds a notification that arrives before notifications are confirmed until after 109', async () => {
    const s = setup();
    s.bt.notifyOnStart = [6, 60];
    s.p.request(CONNECT);
    s.p.request({ op: 'register', charId: 0, service: HR, characteristic: HR_MEASUREMENT });
    s.p.request({ op: 'enableNotifications', charId: 0 });
    await settle();
    assert.deepEqual(s.events.slice(3), [
      { charId: 0, eventId: 109 },
      { charId: 0, eventId: 106, data: [6, 60] },
    ]);
  });

  it('holds a notification that arrives while reconnecting until after 100', async () => {
    const s = await notifying();
    s.bt.dropConnection();
    s.bt.notifyOnStart = [6, 61];
    s.p.request({ op: 'reconnect' });
    await settle();
    assert.deepEqual(s.events, [
      { charId: -1, eventId: 101 },
      { charId: -1, eventId: 100 },
      { charId: 0, eventId: 106, data: [6, 61] },
    ]);
  });

  it('delivers each notification once when the app enables them again', async () => {
    const s = await notifying();
    s.p.request({ op: 'enableNotifications', charId: 0 });
    await settle();
    s.events.length = 0;
    s.bt.notify(HR_MEASUREMENT, [0, 70]);
    assert.deepEqual(s.events, [{ charId: 0, eventId: 106, data: [0, 70] }]);
  });

  it('stops after close', async () => {
    const s = await notifying();
    s.p.request({ op: 'close' });
    await settle();
    assert.equal(s.bt.device.gatt.connected, false);
    s.bt.notify(HR_MEASUREMENT, [0, 1]);
    s.bt.dropConnection();
    assert.deepEqual(s.events, []);
  });

  it('stops searching after close', async () => {
    const s = setup();
    s.bt.requestFailures = 5;
    s.p.request(CONNECT);
    await settle();
    s.p.request({ op: 'close' });
    await s.runTimers();
    assert.equal(s.bt.requests.length, 1);
    assert.deepEqual(s.events, []);
  });

  it('disconnects a device found after close', async () => {
    const s = setup();
    s.bt.holdRequest = true;
    s.p.request(CONNECT);
    await settle();
    s.p.request({ op: 'close' });
    s.bt.release();
    await settle();
    assert.equal(s.bt.device.gatt.connected, false);
    assert.deepEqual(s.events, []);
  });

  it('disconnects a connection that completes after close', async () => {
    const s = setup();
    s.bt.holdConnect = true;
    s.p.request(CONNECT);
    await settle();
    s.p.request({ op: 'close' });
    s.bt.release();
    await settle();
    assert.equal(s.bt.device.gatt.connected, false);
    assert.deepEqual(s.events, []);
  });

  it('disconnects a reconnect that completes after close', async () => {
    const s = await notifying();
    s.bt.dropConnection();
    s.bt.holdConnect = true;
    s.p.request({ op: 'reconnect' });
    await settle();
    s.p.request({ op: 'close' });
    s.bt.release();
    await settle();
    assert.equal(s.bt.device.gatt.connected, false);
    assert.deepEqual(s.ids(), [101]);
  });

  it('logs scan errors other than "no devices found", once each', async () => {
    const s = setup();
    s.bt.scanError = new TypeError('Invalid Service name: 180d');
    s.p.request(CONNECT);
    await settle();
    s.timers.shift()!();
    await settle();
    assert.deepEqual(s.logs.filter((l) => /Invalid Service name/.test(l)).length, 1);
  });

  it('does not log "no devices found"', async () => {
    const s = setup();
    s.bt.requestFailures = 1;
    s.p.request(CONNECT);
    await settle();
    assert.deepEqual(s.logs, []);
  });

  it('turns short and long service UUIDs into full ones, and refuses others', () => {
    assert.equal(serviceUuid('180D'), HR);
    assert.equal(serviceUuid('0x180d'), HR);
    assert.equal(serviceUuid('12345678'), '12345678-0000-1000-8000-00805f9b34fb');
    assert.equal(serviceUuid('E95DD91D-251D-470A-A062-FA1922DFA9A8'), 'e95dd91d-251d-470a-a062-fa1922dfa9a8');
    assert.equal(serviceUuid('heart'), undefined);
    assert.equal(serviceUuid('180'), undefined);
  });

  it('finds UUID candidates in the package', () => {
    assert.deepEqual(findUuidCandidates(pkg([], `var u=${SVC};return function(){}`)), [SVC_TEXT]);
    const hrBytes = '[0xFB,0x34,0x9B,0x5F,0x80,0,0,0x80,0,0x10,0,0,0x0D,0x18,0,0]';
    assert.deepEqual(findUuidCandidates(pkg([], `var u=${hrBytes};return function(){}`)), [HR]);
    assert.deepEqual(findUuidCandidates(pkg([], `return function(){}`)), []);
  });
});
