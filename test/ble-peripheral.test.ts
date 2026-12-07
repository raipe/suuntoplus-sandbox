import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { App, uuidText } from '../src/index.ts';
import { DEVICE_APP, FakePeripheral, pkg, SVC_TEXT, traces } from './helpers.ts';

async function withFake(): Promise<{ app: App; fake: FakePeripheral }> {
  const fake = new FakePeripheral();
  const app = await App.load(pkg(['onLoad', 'onEvent'], DEVICE_APP, { type: 'device' }), { peripheral: fake });
  return { app, fake };
}

describe('BLE peripheral interface', () => {
  it('turns UUID bytes into text', () => {
    assert.equal(uuidText([1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15, 16]), SVC_TEXT);
    assert.equal(uuidText([0x0d, 0x18]), '0000180d-0000-1000-8000-00805f9b34fb');
    assert.equal(uuidText([0x78, 0x56, 0x34, 0x12]), '12345678-0000-1000-8000-00805f9b34fb');
  });

  it("sends the app's calls to the peripheral as requests", async () => {
    const { app, fake } = await withFake();
    app.call('onLoad');
    assert.deepEqual(fake.requests, [{ op: 'connect', search: [[6, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15, 16]] }]);
    fake.emit({ charId: -1, eventId: 111 });
    fake.emit({ charId: -1, eventId: 100 });
    for (const e of [1, 2, 3, 6]) app.call('onEvent', e);
    assert.deepEqual(fake.requests.slice(1), [
      { op: 'register', charId: 0, service: SVC_TEXT, characteristic: SVC_TEXT },
      { op: 'enableNotifications', charId: 0 },
      { op: 'read', charId: 0 },
      { op: 'write', charId: 0, data: [4, 5] },
    ]);
    app.dispose();
  });

  it('runs the handler for peripheral events at once when no script is running', async () => {
    const { app, fake } = await withFake();
    app.call('onLoad');
    app.log.length = 0;
    fake.emit({ charId: -1, eventId: 111 });
    assert.deepEqual(traces(app), ['-1 111']);
    app.dispose();
  });

  it('App.ble throws when the app uses another peripheral', async () => {
    const { app } = await withFake();
    assert.throws(() => app.ble, /App.ble is the simulated peripheral/);
    app.dispose();
  });
});
