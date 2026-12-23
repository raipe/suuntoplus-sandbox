import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { describe, it } from 'node:test';
import { fileURLToPath } from 'node:url';
import { App, AppStorage, JsError, callbacksFromMask, readFea, readZip } from '../src/index.ts';
import { pkg } from './helpers.ts';

const fixture = (name: string) => fileURLToPath(new URL(`./fixtures/${name}.fea`, import.meta.url));
const encoder = new TextEncoder();

/** A zip with the given entries, deflated or stored. */
async function makeZip(entries: Record<string, string>, deflate: boolean): Promise<Uint8Array> {
  const parts: Uint8Array[] = [];
  const central: Uint8Array[] = [];
  let offset = 0;
  for (const [name, text] of Object.entries(entries)) {
    const raw = encoder.encode(text);
    const data = deflate
      ? new Uint8Array(
          await new Response(new Blob([raw]).stream().pipeThrough(new CompressionStream('deflate-raw'))).arrayBuffer(),
        )
      : raw;
    const n = encoder.encode(name);
    const local = new DataView(new ArrayBuffer(30));
    local.setUint32(0, 0x04034b50, true);
    local.setUint16(8, deflate ? 8 : 0, true);
    local.setUint32(18, data.length, true);
    local.setUint32(22, raw.length, true);
    local.setUint16(26, n.length, true);
    const c = new DataView(new ArrayBuffer(46));
    c.setUint32(0, 0x02014b50, true);
    c.setUint16(10, deflate ? 8 : 0, true);
    c.setUint32(20, data.length, true);
    c.setUint32(24, raw.length, true);
    c.setUint16(28, n.length, true);
    c.setUint32(42, offset, true);
    parts.push(new Uint8Array(local.buffer), n, data);
    central.push(new Uint8Array(c.buffer), n);
    offset += 30 + n.length + data.length;
  }
  const cdSize = central.reduce((s, b) => s + b.length, 0);
  const eocd = new DataView(new ArrayBuffer(22));
  eocd.setUint32(0, 0x06054b50, true);
  eocd.setUint16(10, Object.keys(entries).length, true);
  eocd.setUint32(12, cdSize, true);
  eocd.setUint32(16, offset, true);
  const all = [...parts, ...central, new Uint8Array(eocd.buffer)];
  const out = new Uint8Array(all.reduce((s, b) => s + b.length, 0));
  let p = 0;
  for (const b of all) {
    out.set(b, p);
    p += b.length;
  }
  return out;
}

describe('package reading', () => {
  it('reads a .fea built by the SuuntoPlus build library', async () => {
    const p = await readFea(new Uint8Array(await readFile(fixture('counter'))));
    assert.equal(p.manifest.name, 'Counter');
    assert.deepEqual(p.manifest.in?.map((i) => i.name), ['utc', 'hr']);
    assert.deepEqual(
      [...p.callbacks].sort(),
      [
        'evaluate',
        'getSummaryOutputs',
        'getUserInterface',
        'onEvent',
        'onExerciseEnd',
        'onExerciseStart',
        'onLap',
        'onLoad',
      ],
    );
    assert.deepEqual(p.data, { visits: '4', config: { step: 2 } });
    assert.ok(p.files.has('ext1.js') && p.files.has('t.xml'));
  });

  it('decodes the callback mask', () => {
    assert.deepEqual(callbacksFromMask(1 + 2 + 4096 + 16384), ['evaluate', 'onLoad', 'getUserInterface', 'onEvent']);
  });

  it('reads stored and deflated zip entries', async () => {
    for (const deflate of [false, true]) {
      const files = await readZip(await makeZip({ 'a.txt': 'hello hello hello', 'b.txt': '' }, deflate));
      assert.equal(new TextDecoder().decode(files.get('a.txt')), 'hello hello hello');
      assert.equal(files.get('b.txt')?.length, 0);
    }
  });

  it('rejects a package whose main.js is not minified', async () => {
    const zip = await makeZip({ 'manifest.jsn': '{"name":"x"}', 'main.js': 'function onLoad() {}' }, false);
    await assert.rejects(readFea(zip), /not minified/);
  });

  it('rejects files that are not zip archives', async () => {
    await assert.rejects(readFea(encoder.encode('not a zip')), /not a zip/);
  });
});

describe('localStorage', () => {
  it('follows the SuuntoPlus semantics', () => {
    const s = new AppStorage();
    s.load({ n: 3, b: true, o: { a: [1] } });
    assert.equal(s.getItem('n'), '3');
    assert.equal(s.getItem('b'), 'true');
    assert.equal(s.getItem('o'), null); // an object
    assert.deepEqual(s.getObject('o'), { a: [1] });
    assert.equal(s.getObject('n'), null); // a string
    assert.equal(s.getItem('missing'), null);
  });

  it('is reachable from main.js', async () => {
    const app = await App.load(
      pkg(
        ['onLoad'],
        `return function(_e,_,_d){if(2===_e){localStorage.setItem('k',12);localStorage.setObject('o',{x:[1,2]});
         return [localStorage.getItem('k'), localStorage.getObject('o').x[1],
           localStorage.getItem('o'), localStorage.getObject('k')]}}`,
      ),
    );
    assert.deepEqual(app.call('onLoad'), ['12', 2, null, null]);
    assert.deepEqual(app.storage.toJSON(), { k: '12', o: { x: [1, 2] } });
    app.dispose();
  });
});

describe('App', () => {
  it('runs the counter test app through an exercise', async () => {
    const app = await App.load(fixture('counter'), { inputs: { hr: 100 } });
    app.call('onLoad');
    app.call('onExerciseStart');
    assert.deepEqual(app.call('getUserInterface'), { template: 't' });
    for (let t = 0; t < 5; t++) {
      app.setInput('hr', 120 + t * 10);
      app.tick();
    }
    app.call('onLap');
    app.call('onEvent', 3);
    app.call('onExerciseEnd');
    assert.deepEqual(app.outputs(), { ticks: 10, maxHr: 160, laps: 1, lastEvent: 3, visits: 5, extSum: 10 });
    assert.deepEqual(app.call('getSummaryOutputs'), [
      { id: 'maxHr', name: 'Max HR', format: 'Count_Threedigits', value: 160 },
    ]);
    assert.equal(app.storage.getItem('visits'), '5');
    assert.deepEqual(app.log, []);
    app.dispose();
  });

  it('loads from bytes, with storage overrides', async () => {
    const app = await App.load(new Uint8Array(await readFile(fixture('counter'))), { storage: { visits: 41 } });
    app.call('onLoad');
    assert.equal(app.getOutput('visits'), 42);
    app.dispose();
  });

  it('starts inputs at 0 and outputs without a value, and checks names', async () => {
    const app = await App.load(
      pkg([], 'return function(){}', { in: [{ name: 'a', source: 'X', type: 'get' }], out: [{ name: 'b' }] }),
    );
    assert.equal(app.getInput('a'), 0);
    assert.deepEqual(app.outputs(), { b: undefined });
    app.setInput('a', { latitude: 1 });
    assert.deepEqual(app.getInput('a'), { latitude: 1 });
    assert.throws(() => app.setInput('nope', 1), /no input named "nope"/);
    assert.throws(() => app.getOutput('a'), /no output named "a"/);
    app.dispose();
  });

  it('runs top-level code once at load, and only implemented callbacks', async () => {
    const app = await App.load(pkg(['evaluate'], 'var n=0;trace("top");return function(_e){n++;return n}'));
    assert.equal(app.call('evaluate'), 1);
    assert.equal(app.call('onLoad'), undefined); // not implemented: not called
    assert.equal(app.call('evaluate'), 2);
    assert.deepEqual(app.log, [{ kind: 'trace', text: 'top', callback: 'main.js' }]);
    app.dispose();
  });

  it('has no Date, JSON or RegExp, as on the watch', async () => {
    const app = await App.load(
      pkg(
        ['onLoad'],
        'return function(){var err;try{Date.now()}catch(e){err=e.name}' +
          'return [typeof Date,err,typeof JSON,typeof RegExp]}',
      ),
    );
    assert.deepEqual(app.call('onLoad'), ['undefined', 'ReferenceError', 'undefined', 'undefined']);
    app.dispose();
  });

  // Checked on a watch with calibration/engine-probe (2026-12-14).
  it('runs main.js as strict code, as the watch does', async () => {
    const app = await App.load(
      pkg(
        ['onLoad'],
        'return function(){var r=[typeof function(){return this}()];' +
          'try{undeclared=1;r.push("assigned")}catch(e){r.push(e.name)}' +
          'r.push(typeof new Function("return this")());return r}',
      ),
    );
    assert.deepEqual(app.call('onLoad'), ['undefined', 'ReferenceError', 'object']);
    app.dispose();
  });

  it('formats systemEvent output as the watch does', async () => {
    const app = await App.load(
      pkg(['onLoad'], 'return function(){systemEvent("done ", 1);systemEvent("n ", 1.5);systemEvent("type ", "x")}'),
    );
    app.call('onLoad');
    assert.deepEqual(
      app.log.filter((l) => l.kind === 'systemEvent').map((l) => l.text),
      ['done 1.000', 'n 1.500', 'type x'],
    );
    app.dispose();
  });

  it('cuts systemEvent output at 53 characters, as the watch log does', async () => {
    const app = await App.load(pkg(['onLoad'], 'return function(){systemEvent(new Array(61).join("x"), 1)}'));
    app.call('onLoad');
    assert.deepEqual(
      app.log.filter((l) => l.kind === 'systemEvent').map((l) => l.text),
      [new Array(54).join('x')],
    );
    app.dispose();
  });

  it('passes the event code and onEvent id', async () => {
    const app = await App.load(pkg(['onEvent', 'onLap'], 'return function(_e,_,_d){return [_e,_d]}'));
    assert.deepEqual(app.call('onEvent', 7), [16384, 7]);
    assert.deepEqual(app.call('onLap'), [4, undefined]);
    app.dispose();
  });

  it('logs and rethrows callback errors', async () => {
    const app = await App.load(pkg(['onLoad'], 'return function(){null.x}'));
    assert.throws(() => app.call('onLoad'), JsError);
    assert.equal(app.memory().callbacks.onLoad?.errors, 1);
    assert.equal(app.log[0]?.kind, 'error');
    assert.equal(app.log[0]?.callback, 'onLoad');
    app.dispose();
  });

  it('records calls to natives that are not implemented yet, and display calls', async () => {
    const app = await App.load(pkg(['onLoad'], 'return function(){setText("#x", 5);playIndication(function(){})}'));
    app.call('onLoad');
    assert.deepEqual(
      app.log.map((e) => [e.kind, e.text, e.callback]),
      [
        ['ui', 'setText("#x", 5)', 'onLoad'],
        ['unimplemented', 'playIndication([function])', 'onLoad'],
      ],
    );
    assert.equal(app.ui.texts.get('#x'), '5');
    app.dispose();
  });

  it('evalFile loads ext files and rejects others', async () => {
    const app = await App.load(
      pkg(
        ['onLoad', 'onEvent'],
        `return function(_e,_,_d){if(2===_e)return evalFile('{file_path}/ext1.js')(2);
         if(_d===1)return evalFile('{file_path}/ext9.js');return evalFile('{file_path}/data.js')}`,
        {},
        { 'ext1.js': 'function(x){return x*21}' },
      ),
    );
    assert.equal(app.call('onLoad'), 42);
    assert.throws(() => app.call('onEvent', 1), /ext9.js is not in the package/);
    assert.throws(() => app.call('onEvent', 2), /must start with "ext"/);
    app.dispose();
  });
});

describe('App memory', () => {
  it('measures above a baseline that excludes the engine and natives', async () => {
    const app = await App.load(fixture('counter'));
    const m = app.memory();
    assert.ok(m.baseline > 20000, `baseline ${m.baseline}`);
    assert.deepEqual(m.checkpoints.map((c) => c.label), ['compiled', 'loaded']);
    const loaded = m.checkpoints[1]!;
    assert.ok(loaded.live > 500 && loaded.live < 5000, `loaded ${loaded.live}`);
    assert.ok(m.checkpoints[0]!.peak >= loaded.live);
    assert.equal(m.mainJsBytes, app.package.mainJs.length);
    app.dispose();
  });

  it('counts the blocks the app holds above the baseline', async () => {
    const app = await App.load(fixture('counter'));
    const before = app.checkpoint('before').blocks;
    assert.ok(before > 0, `before ${before}`);
    app.engine.evaluate("var kept = []; for (var i = 0; i < 100; i++) kept.push('s' + (1000 + i));");
    const after = app.checkpoint('after').blocks;
    assert.ok(after - before >= 100 && after - before < 110, `${before} -> ${after}`);
    app.dispose();
  });

  it('gives the blocks allocated when the peak was reached, freed ones included', async () => {
    const app = await App.load(fixture('counter'));
    const before = app.checkpoint('before').blocks;
    app.engine.evaluate("(function () { var a = []; for (var i = 0; i < 100; i++) a.push('s' + (1000 + i)); })();");
    const cp = app.checkpoint('after');
    assert.ok(cp.blocks < before + 10, `${before} -> ${cp.blocks}`);
    assert.ok(cp.peakBlocks >= before + 100, `peak blocks ${cp.peakBlocks}`);
    app.dispose();
  });

  it('counts the strings among the blocks, at the checkpoint and at the peak', async () => {
    const app = await App.load(fixture('counter'));
    const before = app.checkpoint('before');
    app.engine.evaluate("var kept = []; for (var i = 0; i < 50; i++) kept.push('k' + (1000 + i));");
    app.engine.evaluate("(function () { var a = []; for (var i = 0; i < 100; i++) a.push('t' + (1000 + i)); })();");
    app.engine.evaluate('var objects = []; for (var i = 0; i < 50; i++) objects.push({ i: i });');
    const cp = app.checkpoint('after');
    const kept = cp.strings - before.strings;
    assert.ok(kept >= 50 && kept < 60, `strings kept ${kept}`);
    assert.ok(cp.peakStrings >= cp.strings + 100 - 10, `strings at the peak ${cp.peakStrings}`);
    assert.ok(cp.blocks - before.blocks >= kept + 100, `blocks ${before.blocks} -> ${cp.blocks}`);
    app.dispose();
  });

  it('gives memory use as a checkpoint does, without a GC', async () => {
    const app = await App.load(fixture('counter'));
    app.checkpoint('before');
    app.engine.evaluate(
      "(function () { var a = []; a.push(a); for (var i = 0; i < 100; i++) a.push('s' + (1000 + i)); })();",
    );
    const use = app.memoryUse();
    assert.deepEqual(app.memoryUse(), use, 'asking changes nothing');
    const cp = app.checkpoint('after');
    assert.ok(use.bytes > cp.live, 'the cycle is still held: no GC was run');
    assert.deepEqual(use.peak, { bytes: cp.peak, blocks: cp.peakBlocks, strings: cp.peakStrings });
    const { bytes, blocks, strings } = app.memoryUse();
    assert.deepEqual({ bytes, blocks, strings }, { bytes: cp.live, blocks: cp.blocks, strings: cp.strings });
    app.dispose();
  });

  it('keeps the highest memory use over checkpoints and breakdowns', async () => {
    const app = await App.load(fixture('counter'));
    app.engine.evaluate('(function () { return new Uint8Array(4000).length; })();');
    const { peak } = app.memoryUse();
    app.checkpoint('a');
    app.breakdown();
    assert.deepEqual(app.memoryUse().peak, peak);
    app.dispose();
  });

  it('shows growth in a leaking app and none in a steady one', async () => {
    const growth = async (name: string) => {
      const app = await App.load(fixture(name), name === 'counter' ? { inputs: { hr: 100 } } : {});
      app.call('onLoad');
      app.call('onExerciseStart');
      for (let t = 0; t < 20; t++) app.tick(); // past the counter app's 10-value history
      const a = app.checkpoint('t20').live;
      for (let t = 0; t < 20; t++) app.tick();
      const b = app.checkpoint('t40').live;
      app.dispose();
      return b - a;
    };
    assert.equal(await growth('counter'), 0);
    assert.ok((await growth('leaky')) > 20 * 20, 'leaky grows by more than 20 B per tick');
  });

  it('evalFile does not leak references', async () => {
    const app = await App.load(
      pkg(
        ['evaluate'],
        'var f;return function(){f=void 0;f=evalFile("{file_path}/ext1.js")}',
        {},
        { 'ext1.js': '{ a: [1, 2, 3] }' },
      ),
    );
    app.tick();
    const a = app.checkpoint('a').live;
    for (let i = 0; i < 50; i++) app.tick();
    assert.equal(app.checkpoint('b').live, a);
    app.dispose();
  });

  it('tracks per-callback peaks', async () => {
    const app = await App.load(pkg(['evaluate'], 'return function(){var t=new Uint8Array(3000);return t.length}'));
    const loaded = app.memory().checkpoints.at(-1)!.live;
    app.tick();
    const s = app.memory().callbacks.evaluate!;
    assert.equal(s.calls, 1);
    assert.ok(s.maxPeak >= 3000 && s.maxLargestRequest >= 3000);
    assert.ok(app.checkpoint('after').live - loaded < 200); // the buffer was garbage
    app.dispose();
  });

  it('reports value stack growth apart from the largest block', async () => {
    const app = await App.load(pkg(['evaluate'], 'return function(){return new Array(2001).join("x").length}'), {
      blockLimit: 0,
    });
    app.tick();
    const s = app.memory().callbacks.evaluate!;
    assert.ok(s.maxLargestRequest < 2100, `largest block ${s.maxLargestRequest}`);
    assert.ok(s.maxLargestEngineRequest > 8000, `engine block ${s.maxLargestEngineRequest}`);
    const cp = app.checkpoint('after');
    assert.equal(cp.largestRequest, s.maxLargestRequest);
    assert.equal(cp.largestEngineRequest, s.maxLargestEngineRequest);
    app.dispose();
  });

  it('enforces memoryLimit above the baseline', async () => {
    const app = await App.load(
      pkg(
        ['evaluate'],
        'var held=[];return function(){try{for(;;)held.push(new Uint8Array(1000))}catch(e){return held.length}}',
      ),
      { memoryLimit: 10 * 1024 },
    );
    const n = app.call('evaluate') as number;
    assert.ok(n >= 8 && n <= 10, `held ${n}`);
    const m = app.memory();
    assert.ok(m.refused > 0);
    assert.ok(m.failed > 0);
    app.dispose();
  });

  it("fails single allocations over the watch's block limit", async () => {
    const app = await App.load(
      pkg(['evaluate'], 'return function(){try{new Uint8Array(5000);return "made"}catch(e){return "failed"}}'),
    );
    assert.equal(app.call('evaluate'), 'failed');
    const m = app.memory();
    assert.equal(m.blockLimit, 4096);
    assert.equal(m.oversize, 11);
    assert.equal(m.largestOversize, 5012);
    app.dispose();
  });
});
