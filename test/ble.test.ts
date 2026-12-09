import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { App } from '../src/index.ts';
import { DEVICE_APP, FakePeripheral, pkg, SVC_TEXT, traces } from './helpers.ts';

/** The device app, connected. */
async function loaded(): Promise<App> {
  const app = await App.load(pkg(['onLoad', 'onEvent'], DEVICE_APP, { type: 'device' }));
  app.call('onLoad');
  return app;
}

/** The device app, connected, with characteristic 0 registered and notifying; the log is cleared. */
async function connected(): Promise<App> {
  const app = await loaded();
  app.call('onEvent', 1);
  app.call('onEvent', 2);
  app.log.length = 0;
  return app;
}

describe('BLE (appConn)', () => {
  it('connects at once: CONNECT_DONE and CONNECTED arrive after the calling callback', async () => {
    const app = await loaded();
    assert.deepEqual(traces(app), ['id number', '-1 111', '-1 100']);
    app.dispose();
  });

  it('answers regUuid with UUID_REGISTERED and enaCharNotf with CONFIG_DONE', async () => {
    const app = await loaded();
    app.log.length = 0;
    app.call('onEvent', 1);
    app.call('onEvent', 2);
    assert.deepEqual(traces(app), ['called', '0 107', 'called', '0 109']);
    app.dispose();
  });

  it('delivers notifications only once they are enabled', async () => {
    const app = await loaded();
    app.call('onEvent', 1);
    assert.equal(app.ble.notifying(0), false);
    assert.equal(app.ble.notify(0, [9, 8]), false);
    app.call('onEvent', 2);
    assert.equal(app.ble.notifying(0), true);
    app.log.length = 0;
    assert.equal(app.ble.notify(0, [9, 8, 7]), true);
    assert.deepEqual(traces(app), ['0 106 9,8,7']);
    app.dispose();
  });

  it('counts the handler under "BLE event"', async () => {
    const app = await connected();
    app.ble.notify(0, [1]);
    assert.ok((app.memory().callbacks['BLE event']?.calls ?? 0) >= 1);
    app.dispose();
  });

  it('reads the last value notified, and fails a read before any', async () => {
    const app = await connected();
    app.call('onEvent', 3);
    app.ble.notify(0, [5, 6]);
    app.call('onEvent', 3);
    assert.deepEqual(traces(app), ['called', '0 103', '0 106 5,6', 'called', '0 102 5,6']);
    app.dispose();
  });

  it('records writes, answers WRITE_DONE, and refuses more than 20 bytes', async () => {
    const app = await connected();
    app.call('onEvent', 6);
    assert.deepEqual(app.ble.writes, [{ charId: 0, data: [4, 5] }]);
    assert.deepEqual(traces(app), ['called', '0 104']);
    assert.throws(() => app.call('onEvent', 25), /Duktape BLE API err 5/);
    app.dispose();
  });

  it('throws as the watch does for a characteristic that is not registered or a second registration', async () => {
    const app = await loaded();
    assert.throws(() => app.call('onEvent', 2), /Duktape BLE API err 7/);
    app.call('onEvent', 1);
    assert.throws(() => app.call('onEvent', 1), /Duktape BLE API err 6/);
    app.dispose();
  });
});

describe('BLE failures and disconnects', () => {
  it('delivers a disconnect and the reconnect', async () => {
    const app = await connected();
    app.ble.disconnect();
    assert.deepEqual(traces(app), ['-1 101', '-1 100']);
    app.dispose();
  });

  it('waits for the device to come back', async () => {
    const app = await connected();
    app.ble.disconnect({ stayAway: true });
    assert.deepEqual(traces(app), ['-1 101']);
    app.ble.comeBack();
    assert.deepEqual(traces(app), ['-1 101', '-1 100']);
    assert.equal(app.ble.notify(0, [1]), true);
    assert.equal(traces(app).at(-1), '0 106 1');
    app.dispose();
  });

  it('fails a connect: 112, then the id is gone', async () => {
    const app = await App.load(pkg(['onLoad', 'onEvent'], DEVICE_APP, { type: 'device' }));
    app.ble.failNext('connect');
    app.call('onLoad');
    assert.deepEqual(traces(app), ['id number', '-1 112']);
    assert.throws(() => app.call('onEvent', 1), /Duktape BLE API err 3/);
    app.dispose();
  });

  it('forgets registrations after a failed connect, so the app can connect and register again', async () => {
    const fake = new FakePeripheral();
    const app = await App.load(pkg(['onLoad', 'onEvent'], DEVICE_APP, { type: 'device' }), { peripheral: fake });
    app.call('onLoad');
    app.call('onEvent', 1);
    fake.emit({ charId: -1, eventId: 112 });
    app.call('onLoad');
    assert.doesNotThrow(() => app.call('onEvent', 1));
    app.dispose();
  });

  it('fails a registration with 108, after which the characteristic can be registered again', async () => {
    const app = await loaded();
    app.log.length = 0;
    app.ble.failNext('register');
    app.call('onEvent', 1);
    assert.deepEqual(traces(app), ['called', '0 108']);
    assert.doesNotThrow(() => app.call('onEvent', 1));
    app.dispose();
  });

  it('fails enabling notifications with 110', async () => {
    const app = await loaded();
    app.call('onEvent', 1);
    app.log.length = 0;
    app.ble.failNext('enableNotifications');
    app.call('onEvent', 2);
    assert.deepEqual(traces(app), ['called', '0 110']);
    assert.equal(app.ble.notify(0, [1]), false);
    app.dispose();
  });

  it('fails a read with 103 and a write with 105', async () => {
    const app = await connected();
    app.ble.notify(0, [7]);
    app.log.length = 0;
    app.ble.failNext('read');
    app.call('onEvent', 3);
    app.ble.failNext('write');
    app.call('onEvent', 6);
    assert.deepEqual(traces(app), ['called', '0 103', 'called', '0 105']);
    assert.deepEqual(app.ble.writes, []);
    app.dispose();
  });

  it('drops and logs a notification that is not enabled', async () => {
    const fake = new FakePeripheral();
    const app = await App.load(pkg(['onLoad', 'onEvent'], DEVICE_APP, { type: 'device' }), { peripheral: fake });
    app.call('onLoad');
    fake.emit({ charId: -1, eventId: 111 });
    fake.emit({ charId: -1, eventId: 100 });
    app.call('onEvent', 1);
    app.log.length = 0;
    fake.emit({ charId: 0, eventId: 106, data: [1] });
    assert.deepEqual(traces(app), []);
    assert.ok(app.log.some((e) => e.kind === 'ble' && /has not enabled/.test(e.text)));
    app.dispose();
  });

  it('logs notifications longer than 124 bytes, and delivers them', async () => {
    const app = await connected();
    app.ble.notify(0, new Array(125).fill(1));
    assert.equal(traces(app).length, 1);
    assert.ok(app.log.some((e) => e.kind === 'ble' && /125 bytes/.test(e.text)));
    app.dispose();
  });

  it('closes the peripheral on dispose and ignores events after it', async () => {
    const fake = new FakePeripheral();
    const app = await App.load(pkg(['onLoad', 'onEvent'], DEVICE_APP, { type: 'device' }), { peripheral: fake });
    app.call('onLoad');
    fake.emit({ charId: -1, eventId: 111 });
    app.dispose();
    assert.deepEqual(fake.requests.at(-1), { op: 'close' });
    assert.doesNotThrow(() => fake.emit({ charId: -1, eventId: 100 }));
  });
});

describe('Simulated peripheral state', () => {
  it('lists registered characteristics with their notification state and value', async () => {
    const app = await loaded();
    assert.equal(app.ble.connected, true);
    assert.deepEqual(app.ble.characteristics(), []);
    app.call('onEvent', 1);
    assert.deepEqual(app.ble.characteristics(), [{ charId: 0, service: SVC_TEXT, characteristic: SVC_TEXT, notifying: false }]);
    app.call('onEvent', 2);
    app.ble.notify(0, [7, 8]);
    assert.deepEqual(app.ble.characteristics(), [
      { charId: 0, service: SVC_TEXT, characteristic: SVC_TEXT, notifying: true, value: [7, 8] },
    ]);
    app.dispose();
  });

  it('does not list a registration that failed', async () => {
    const app = await loaded();
    app.ble.failNext('register');
    app.call('onEvent', 1);
    assert.deepEqual(app.ble.characteristics(), []);
    app.dispose();
  });

  it('is not connected while the device stays away, and keeps registrations over the reconnect', async () => {
    const app = await connected();
    app.ble.disconnect({ stayAway: true });
    assert.equal(app.ble.connected, false);
    app.ble.comeBack();
    assert.equal(app.ble.connected, true);
    assert.equal(app.ble.characteristics()[0]?.notifying, true);
    app.dispose();
  });

  it('starts a new connect with no registrations', async () => {
    const app = await App.load(pkg(['onLoad', 'onEvent'], DEVICE_APP, { type: 'device' }));
    app.ble.failNext('connect');
    app.call('onLoad');
    assert.equal(app.ble.connected, false);
    app.call('onLoad');
    assert.equal(app.ble.connected, true);
    assert.deepEqual(app.ble.characteristics(), []);
    app.dispose();
  });
});
