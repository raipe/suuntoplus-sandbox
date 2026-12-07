import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { App, ReplayPeripheral, type BleTrace, type TraceEntry } from '../src/index.ts';
import { DEVICE_APP, pkg, SVC_TEXT, traces } from './helpers.ts';

const SEARCH = [[6, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15, 16]];

const trace = (entries: TraceEntry[]): BleTrace => ({ format: 'suuntoplus-ble-trace', version: 1, recorded: '2026-12-08T10:00:00Z', entries });

/** Connected, registered and notifying, then `rest`. */
const session = (rest: TraceEntry[], registered = 107): BleTrace =>
  trace([
    { t: 0, request: { op: 'connect', search: SEARCH } },
    { t: 40, event: { charId: -1, eventId: 111 } },
    { t: 40, event: { charId: -1, eventId: 100 } },
    { t: 100, request: { op: 'register', charId: 0, service: SVC_TEXT, characteristic: SVC_TEXT } },
    { t: 110, event: { charId: 0, eventId: registered } },
    { t: 120, request: { op: 'enableNotifications', charId: 0 } },
    { t: 130, event: { charId: 0, eventId: 109 } },
    ...rest,
  ]);

/** The app replaying `t`: loaded, onLoad run (connect). */
async function replaying(t: BleTrace): Promise<App> {
  const app = await App.load(pkg(['onLoad', 'onEvent'], DEVICE_APP, { type: 'device' }), { peripheral: new ReplayPeripheral(t) });
  app.call('onLoad');
  return app;
}

/** Registered and notifying, log cleared. */
async function ready(t: BleTrace): Promise<App> {
  const app = await replaying(t);
  app.call('onEvent', 1);
  app.call('onEvent', 2);
  app.log.length = 0;
  return app;
}

const bleLog = (app: App) => app.log.filter((e) => e.kind === 'ble').map((e) => e.text);

describe('BLE trace replay', () => {
  it('answers requests from the trace', async () => {
    const app = await replaying(session([]));
    app.call('onEvent', 1);
    app.call('onEvent', 2);
    assert.deepEqual(traces(app), ['id number', '-1 111', '-1 100', 'called', '0 107', 'called', '0 109']);
    assert.deepEqual(bleLog(app), []);
    app.dispose();
  });

  it('delivers notifications at their recorded time', async () => {
    const app = await ready(
      session([
        { t: 2500, event: { charId: 0, eventId: 106, data: [0, 72] } },
        { t: 3000, event: { charId: 0, eventId: 106, data: [0, 80] } },
      ]),
    );
    app.tick();
    app.tick();
    assert.deepEqual(traces(app), []);
    app.tick();
    assert.deepEqual(traces(app), ['0 106 0,72', '0 106 0,80']);
    app.dispose();
  });

  it('replays recorded failures', async () => {
    const app = await replaying(session([], 108));
    app.log.length = 0;
    app.call('onEvent', 1);
    assert.deepEqual(traces(app), ['called', '0 108']);
    app.dispose();
  });

  it('logs a write that differs from the trace, and answers it', async () => {
    const app = await ready(session([{ t: 200, request: { op: 'write', charId: 0, data: [9] } }, { t: 210, event: { charId: 0, eventId: 104 } }]));
    app.call('onEvent', 6);
    assert.deepEqual(traces(app), ['called', '0 104']);
    assert.match(bleLog(app).join('\n'), /write on 0 differs from the trace/);
    app.dispose();
  });

  it('logs a request the trace lacks, and answers it as the simulated peripheral would', async () => {
    const app = await ready(session([]));
    app.call('onEvent', 3);
    assert.deepEqual(traces(app), ['called', '0 103']);
    assert.match(bleLog(app).join('\n'), /read on 0 is not in the trace/);
    app.dispose();
  });

  it('replays a disconnect that never reconnects', async () => {
    const app = await ready(session([{ t: 4000, event: { charId: -1, eventId: 101 } }, { t: 4000, request: { op: 'reconnect' } }]));
    app.tick(4);
    assert.deepEqual(traces(app), ['-1 101']);
    assert.deepEqual(bleLog(app), []);
    app.dispose();
  });

  it('replays a disconnect and the reconnect', async () => {
    const app = await ready(
      session([
        { t: 4000, event: { charId: -1, eventId: 101 } },
        { t: 4000, request: { op: 'reconnect' } },
        { t: 6500, event: { charId: -1, eventId: 100 } },
      ]),
    );
    app.tick(5);
    assert.deepEqual(traces(app), ['-1 101']);
    app.tick(2);
    assert.deepEqual(traces(app), ['-1 101', '-1 100']);
    app.dispose();
  });

  it('stops at the end of the trace', async () => {
    const app = await ready(session([{ t: 1500, event: { charId: 0, eventId: 106, data: [1] } }]));
    app.tick(10);
    assert.deepEqual(traces(app), ['0 106 1']);
    app.dispose();
  });
});
