import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { App, CALLBACKS, type CallbackName, type FeaPackage } from '../src/index.ts';

const encoder = new TextEncoder();

function pkg(body: string): FeaPackage {
  const callbacks: CallbackName[] = ['onLoad', 'onEvent'];
  const mask = callbacks.reduce((m, c) => m | CALLBACKS[c], 0);
  const mainJs = encoder.encode(`// ${mask}\n${body}`);
  return { manifest: { name: 'test', type: 'device' }, mainJs, callbacks, files: new Map([['main.js', mainJs]]) };
}

const SVC = '[1,2,3,4,5,6,7,8,9,10,11,12,13,14,15,16]';

// A device app: onLoad connects, onEvent 1 registers characteristic 0, onEvent 2 enables its
// notifications, onEvent 3 reads it, onEvent 4 writes _d-sized data. The handler traces every event.
const DEVICE_APP = `var c,h=function(ch,ev,d){trace(ch+' '+ev+(d?' '+Array.prototype.join.call(d,','):''))};
return function(_e,_,_d){
if(2===_e){c=appConn.connect(enabledZappId,h,[6].concat(${SVC}));trace('id '+typeof c)}
if(16384===_e){
 if(1===_d)appConn.regUuid(c,0,${SVC},${SVC});
 if(2===_d)appConn.enaCharNotf(c,0);
 if(3===_d)appConn.readChar(c,0);
 if(_d>=4){var w=[];for(var i=4;i<_d;i++)w.push(i);appConn.writeChar(c,0,w)}
 trace('called')
}}`;

const traces = (app: App) => app.log.filter((e) => e.kind === 'trace').map((e) => e.text);

/** The device app, connected. */
async function loaded(): Promise<App> {
  const app = await App.load(pkg(DEVICE_APP));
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
