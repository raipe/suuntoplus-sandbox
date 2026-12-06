import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { App, CALLBACKS, Engine, computeBreakdown, type CallbackName, type FeaPackage, type HeapWalk } from '../src/index.ts';

const encoder = new TextEncoder();
const sum = (w: HeapWalk) => w.items.reduce((s, i) => s + i.bytes, 0);

function pkg(callbacks: CallbackName[], body: string, files: Record<string, string> = {}): FeaPackage {
  const mask = callbacks.reduce((m, c) => m | CALLBACKS[c], 0);
  const mainJs = encoder.encode(`// ${mask}\n${body}`);
  const all = new Map(Object.entries(files).map(([k, v]) => [k, encoder.encode(v)]));
  all.set('main.js', mainJs);
  return { manifest: { name: 'test' }, mainJs, callbacks, files: all };
}

describe('heap walk', () => {
  for (const variant of ['lowmem', 'default'] as const) {
    it(`accounts for every byte the engine allocates (${variant})`, async () => {
      const engine = await Engine.create({ variant });
      engine.gc();
      const before = engine.heapWalk();
      assert.equal(before.live, engine.stats().live);
      engine.evaluate('var u = new Uint8Array(4000); var s = "abc"; for (var i = 0; i < 6; i++) s += s; var o = { alpha: 1, beta: [1, 2, 3] };', {
        name: 'test.js',
      });
      engine.gc();
      const after = engine.heapWalk();
      // The engine's own blocks (heap struct, string table) do not change, so items account for all growth.
      assert.equal(sum(after) - sum(before), after.live - before.live);
      const added = after.items.filter((i) => !before.items.some((b) => b.id === i.id));
      const u8 = added.find((i) => i.description === 'Uint8Array(4000)');
      assert.equal(u8?.kind, 'buffer');
      if (variant === 'lowmem') assert.equal(u8?.bytes, 4068);
      assert.ok(added.some((i) => i.kind === 'string' && i.description.startsWith('abcabc')));
      assert.ok(added.some((i) => i.kind === 'object' && i.description === 'Object {alpha, beta}'));
      assert.ok(added.some((i) => i.kind === 'array' && i.description === 'length 3'));
      engine.dispose();
    });
  }

  for (const variant of ['lowmem', 'default'] as const) {
    it(`never gives a new item the id of a freed one (${variant})`, async () => {
      const engine = await Engine.create({ variant });
      const object = (keys: string) => engine.heapWalk().items.find((i) => i.description === `Object {${keys}}`);
      engine.evaluate('var o = { first: 1 };');
      const first = object('first');
      engine.evaluate('o = null; var p = { again: 1 };'); // freed by refcount; the same size takes its block
      const again = object('again');
      assert.ok(first && again);
      assert.notEqual(again.id, first.id);
      engine.dispose();
    });
  }

  it('lists keys that are not ASCII, and leaves out symbols', async () => {
    const engine = await Engine.create();
    engine.evaluate('var p = { ä: 1 }; p[Symbol("s")] = 2;');
    assert.ok(engine.heapWalk().items.some((i) => i.description === 'Object {ä}'));
    engine.dispose();
  });

  it('names the source and position of compiled code', async () => {
    const engine = await Engine.create();
    engine.evaluate('var f = function () { return 1; }; function g() { return 2; }', { name: 'lib.js' });
    const code = engine.heapWalk().items.filter((i) => i.kind === 'code' && i.source === 'lib.js');
    assert.deepEqual(code.map((i) => i.description).sort(), ['lib.js, function 1', 'lib.js, function 2: g']); // source order
    engine.dispose();
  });
});

describe('breakdown', () => {
  it('splits the bytes above the baseline by kind and by source', async () => {
    const app = await App.load(
      pkg(['onLoad'], 'var keep=[];return function(){for(var i=0;i<20;i++)keep.push({n:i});keep.push(new Uint8Array(1000))}', {
        't.xml': '<uiView><onLoad>var viewText = "x"; for (var i = 0; i &lt; 9; i++) viewText += viewText; var draw = function () { return viewText.length; };</onLoad></uiView>',
      }),
      { breakdown: true },
    );
    app.call('onLoad');
    app.openView('t');
    const b = app.breakdown(5);
    const cp = app.checkpoint('now');
    assert.equal(b.total, cp.live);
    assert.deepEqual(cp.breakdown?.kinds, b.kinds);
    assert.equal(Object.values(b.kinds).reduce((s, k) => s + k.bytes, 0), b.total);
    assert.equal(b.kinds.object?.count, 22); // 20 {n}, and the prototype objects of the dispatcher and draw
    assert.ok((b.kinds.string?.bytes ?? 0) > 512); // viewText
    assert.deepEqual(b.bySource.map((s) => s.source).sort(), ['main.js', 't.xml onLoad']);
    assert.equal(b.largest.length, 5);
    assert.equal(b.largest[0]!.description, 'Uint8Array(1000)');
    assert.equal(app.memory().checkpoints[0]!.breakdown?.total, app.memory().checkpoints[0]!.live); // "compiled"
    app.dispose();
  });

  it('computes growth of items that existed at the baseline', () => {
    const base: HeapWalk = { live: 100, items: [{ kind: 'object', bytes: 40, id: 1, description: 'global' }, { kind: 'string', bytes: 20, id: 2, description: 'gone' }] };
    const now: HeapWalk = { live: 150, items: [{ kind: 'object', bytes: 60, id: 1, description: 'global' }, { kind: 'string', bytes: 50, id: 3, description: 'new' }] };
    const b = computeBreakdown(base, now);
    assert.deepEqual(b.kinds, { object: { count: 0, bytes: 20 }, string: { count: 0, bytes: 30 } });
    assert.equal(b.total, 50);
    assert.deepEqual(b.largest.map((i) => [i.description, i.bytes, i.grown]), [['new', 50, false], ['global', 20, true]]);
  });
});

describe('gcAfterScripts', () => {
  it('collects garbage between callbacks, so it does not raise later peaks', async () => {
    // Each call leaves self-referencing garbage that only a mark-and-sweep GC frees.
    const body = 'return function(){for(var i=0;i<50;i++){var o={b:new Uint8Array(100)};o.self=o}}';
    const run = async (gcAfterScripts: boolean) => {
      const app = await App.load(pkg(['evaluate'], body), { gcAfterScripts });
      app.tick(5);
      const peak = app.memory().callbacks.evaluate!.maxPeak;
      app.dispose();
      return peak;
    };
    const waits = await run(false);
    const collected = await run(true);
    assert.ok(collected < waits, `peak with GC ${collected}, without ${waits}`);
  });
});
