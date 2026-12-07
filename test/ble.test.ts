import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { App } from '../src/index.ts';
import { DEVICE_APP, pkg, traces } from './helpers.ts';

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
