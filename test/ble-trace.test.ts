import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { App, formatTrace, parseTrace, RecordingPeripheral, SimulatedPeripheral } from '../src/index.ts';
import { DEVICE_APP, pkg, SVC_TEXT } from './helpers.ts';

async function recorded(): Promise<{ app: App; rec: RecordingPeripheral; at: (ms: number) => void }> {
  let now = 5000;
  const rec = new RecordingPeripheral(new SimulatedPeripheral(), { app: 'test', clock: () => now });
  const app = await App.load(pkg(['onLoad', 'onEvent'], DEVICE_APP, { type: 'device' }), { peripheral: rec });
  return { app, rec, at: (ms) => (now = ms) };
}

describe('BLE trace recording', () => {
  it('records requests and events with times since connect', async () => {
    const { app, rec, at } = await recorded();
    app.call('onLoad');
    at(5250);
    app.call('onEvent', 1);
    assert.deepEqual(rec.trace().entries, [
      { t: 0, request: { op: 'connect', search: [[6, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15, 16]] } },
      { t: 0, event: { charId: -1, eventId: 111 } },
      { t: 0, event: { charId: -1, eventId: 100 } },
      { t: 250, request: { op: 'register', charId: 0, service: SVC_TEXT, characteristic: SVC_TEXT } },
      { t: 250, event: { charId: 0, eventId: 107 } },
    ]);
    assert.equal(rec.trace().app, 'test');
    assert.equal(rec.trace().format, 'suuntoplus-ble-trace');
    assert.equal(rec.trace().version, 1);
    app.dispose();
  });

  it('records the connect at 0 with a running clock', async () => {
    let now = 100;
    const rec = new RecordingPeripheral(new SimulatedPeripheral(), { clock: () => now++ });
    const app = await App.load(pkg(['onLoad', 'onEvent'], DEVICE_APP, { type: 'device' }), { peripheral: rec });
    app.call('onLoad');
    assert.equal(rec.trace().entries[0]!.t, 0);
    app.dispose();
  });

  it('formats a trace with one entry per line, and parses it back', async () => {
    const { app, rec } = await recorded();
    app.call('onLoad');
    const text = formatTrace(rec.trace());
    assert.equal(text.split('\n').filter((l) => l.includes('"t":')).length, rec.trace().entries.length);
    assert.deepEqual(parseTrace(text), rec.trace());
    app.dispose();
  });

  it('does not record close', async () => {
    const { app, rec } = await recorded();
    app.call('onLoad');
    app.dispose();
    assert.ok(rec.trace().entries.every((e) => !('request' in e) || e.request.op !== 'close'));
  });

  it('parses what it wrote', async () => {
    const { app, rec } = await recorded();
    app.call('onLoad');
    assert.deepEqual(parseTrace(JSON.stringify(rec.trace())), rec.trace());
    app.dispose();
  });

  it('refuses other JSON', () => {
    assert.throws(() => parseTrace('{}'), /not a BLE trace/);
    assert.throws(() => parseTrace('x'), /not a BLE trace/);
    assert.throws(() => parseTrace(JSON.stringify({ format: 'suuntoplus-ble-trace', version: 2, entries: [] })), /unsupported BLE trace version 2/);
    assert.throws(() => parseTrace(JSON.stringify({ format: 'suuntoplus-ble-trace', version: 1 })), /not a BLE trace/);
  });
});
