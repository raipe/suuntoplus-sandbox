import assert from 'node:assert/strict';
import { after, before, describe, it } from 'node:test';
import { Engine, JsError, JsRef, WATCH_BLOCK_LIMIT, type EngineVariant } from '../src/index.ts';

for (const variant of ['lowmem', 'default'] as EngineVariant[]) {
  describe(`Engine (${variant})`, () => {
    let engine: Engine;
    before(async () => {
      engine = await Engine.create({ variant });
    });
    after(() => engine.dispose());

    describe('layout', () => {
      it('is a 32-bit build with packed 8-byte values, like the watch', () => {
        const l = engine.layout();
        assert.equal(l.duktape, 20700);
        assert.equal(l.ptr, 4);
        assert.equal(l.tval, 8);
        assert.equal(l.packedTval, true);
      });
    });

    describe('values', () => {
      it('round-trips every value type', () => {
        const value = {
          u: undefined,
          n: null,
          t: true,
          f: false,
          num: -1.5,
          nan: NaN,
          inf: -Infinity,
          s: 'äö €',
          a: [1, 'x', [null]],
          o: { nested: { deep: 1 } },
          b: new Uint8Array([0, 1, 255]),
        };
        const identity = engine.evaluate('(function (v) { return v; })', { kind: 'expression', asRef: true }) as JsRef;
        assert.deepEqual(engine.call(identity, [value]), value);
        identity.release();
      });

      it('passes a Uint8Array as a Uint8Array', () => {
        const fn = engine.evaluate('(function (b) { return [b instanceof Uint8Array, b.length, b[2]]; })', {
          kind: 'expression',
          asRef: true,
        }) as JsRef;
        assert.deepEqual(engine.call(fn, [new Uint8Array([7, 8, 9])]), [true, 3, 9]);
        fn.release();
      });

      it('returns functions as references', () => {
        const fn = engine.evaluate('(function () { return 42; })', { kind: 'expression' });
        assert.ok(fn instanceof JsRef);
        assert.equal(engine.call(fn), 42);
        fn.release();
      });

      it('rejects values it cannot copy', () => {
        assert.throws(() => engine.set(engine.global, 'x', new Date() as never), TypeError);
        const cyclic: Record<string, unknown> = {};
        cyclic.self = cyclic;
        assert.throws(() => engine.set(engine.global, 'x', cyclic as never), RangeError);
      });
    });

    describe('evaluate', () => {
      it('runs a program and returns its completion value', () => {
        assert.equal(engine.evaluate('var a = 1; a + 1;'), 2);
      });

      it('compiles a function body and returns the function', () => {
        const outer = engine.evaluate('var n = 0; return function (d) { n += d; return n; };', {
          kind: 'functionBody',
        }) as JsRef;
        const inner = engine.call(outer, [], { asRef: true }) as JsRef;
        assert.equal(engine.call(inner, [2]), 2);
        assert.equal(engine.call(inner, [3]), 5);
        outer.release();
        inner.release();
      });

      it('evaluates an expression', () => {
        assert.deepEqual(engine.evaluate('[1, 2].concat([3])', { kind: 'expression' }), [1, 2, 3]);
      });

      it('compiles strict code on request, of every kind', () => {
        const thisType = 'typeof function () { return this; }()';
        assert.equal(engine.evaluate(thisType, { kind: 'expression' }), 'object');
        assert.equal(engine.evaluate(thisType, { kind: 'expression', strict: true }), 'undefined');
        assert.equal(engine.evaluate(thisType + ';', { strict: true }), 'undefined');
        const body = engine.evaluate(`return ${thisType};`, { kind: 'functionBody', strict: true, asRef: true });
        assert.equal(engine.call(body as JsRef), 'undefined');
        (body as JsRef).release();
      });

      it('throws syntax errors as JsError', () => {
        assert.throws(
          () => engine.evaluate('var = ;'),
          (e: unknown) => e instanceof JsError && e.jsName === 'SyntaxError',
        );
      });

      it('rejects regular expression literals, as the watch does', () => {
        assert.throws(
          () => engine.evaluate("/a+/.test('aa')"),
          (e: unknown) => e instanceof JsError && e.jsName === 'SyntaxError',
        );
      });

      it('throws runtime errors as JsError', () => {
        assert.throws(
          () => engine.evaluate('null.x'),
          (e: unknown) => e instanceof JsError && e.jsName === 'TypeError',
        );
        assert.throws(() => engine.evaluate('throw "plain"'), /plain/);
      });
    });

    describe('references', () => {
      it('reads and writes properties by reference', () => {
        const arr = engine.evaluate('globalThis.io = [1, 2, 3]; io', { asRef: true }) as JsRef;
        engine.set(arr, 1, 20);
        assert.equal(engine.get(arr, 1), 20);
        assert.deepEqual(engine.evaluate('io'), [1, 20, 3]);
        arr.release();
      });

      it('calls a function with any value as this', () => {
        const self = engine.evaluate("(function () { 'use strict'; return this; })", { asRef: true }) as JsRef;
        assert.equal(engine.call(self), undefined);
        assert.equal(engine.call(self, [], { thisArg: 980001 }), 980001);
        const obj = engine.evaluate('({ k: 1 })', { asRef: true }) as JsRef;
        assert.deepEqual(engine.call(self, [], { thisArg: obj }), { k: 1 });
        obj.release();
        self.release();
      });

      it('returns primitives by value even with asRef', () => {
        assert.equal(engine.evaluate('7', { asRef: true }), 7);
      });

      it('rejects a released reference', () => {
        const ref = engine.evaluate('({})', { kind: 'expression', asRef: true }) as JsRef;
        ref.release();
        assert.throws(() => engine.get(ref, 'x'), JsError);
      });

      it('rejects references from another engine', async () => {
        const other = await Engine.create({ variant });
        assert.throws(() => engine.get(other.global, 'x'), TypeError);
        other.dispose();
      });
    });

    describe('host functions', () => {
      it('receives arguments and returns values', () => {
        engine.defineFunction(engine.global, 'hostAdd', (a, b) => (a as number) + (b as number));
        assert.equal(engine.evaluate('hostAdd(2, 3)'), 5);
      });

      it('raises host exceptions in the engine with their type', () => {
        engine.defineFunction(engine.global, 'hostFail', () => {
          throw new RangeError('too big');
        });
        assert.equal(
          engine.evaluate('try { hostFail(); "no" } catch (e) { (e instanceof RangeError) + ":" + e.message }'),
          'true:too big',
        );
      });

      it('can call back into the engine (re-entrancy)', () => {
        engine.defineFunction(engine.global, 'hostApply', (fn, x) => {
          const r = engine.call(fn as JsRef, [x]);
          (fn as JsRef).release();
          return r;
        });
        assert.equal(
          engine.evaluate('hostApply(function (v) { return hostApply(function (w) { return w * 2; }, v) + 1; }, 5)'),
          11,
        );
      });

      it('installs on any object', () => {
        const obj = engine.evaluate('globalThis.$ = {}; $', { asRef: true }) as JsRef;
        engine.defineFunction(obj, 'get', (path) => `value of ${String(path)}`);
        assert.equal(engine.evaluate('$.get("/Dev/Time")'), 'value of /Dev/Time');
        obj.release();
      });
    });

    describe('engine behaviour', () => {
      it('passes sanity checks for NaN boxing, typed arrays, errors and recursion', () => {
        const source = `
          (function () {
            var fails = [];
            function eq(name, got, want) { if (got !== want) fails.push(name + ': ' + got); }
            var nan = 0 / 0;
            eq('NaN', nan === nan, false);
            eq('NaN in array', isNaN([1, nan][1]), true);
            var f = new Float32Array(1); f[0] = nan; eq('Float32Array NaN', isNaN(f[0]), true);
            eq('-0', 1 / -0, -Infinity);
            eq('float math', Math.round(Math.sin(1.2345) * 1e9), 943983324);
            eq('int overflow', 0x7fffffff + 1, 2147483648);
            eq('JSON', JSON.stringify(JSON.parse('{"a":[1,2.5,"x",null,true]}')), '{"a":[1,2.5,"x",null,true]}');
            var caught = 0;
            for (var i = 0; i < 100; i++) { try { null.x; } catch (e) { caught++; } }
            eq('try/catch', caught, 100);
            function depth(n) { return n === 0 ? 0 : 1 + depth(n - 1); }
            eq('recursion', depth(90), 90);
            try { (function r() { r(); })(); fails.push('no stack overflow'); }
            catch (e) { eq('overflow', e instanceof RangeError, true); }
            return fails.join('; ');
          })()`;
        assert.equal(engine.evaluate(source, { kind: 'expression' }), '');
      });
    });
  });
}

describe('memory', () => {
  it('allocates 1,036 bytes for the data of a Uint8Array(1024) (lowmem), as the watch does', async () => {
    const engine = await Engine.create();
    engine.evaluate('var keep = null;'); // the global variable itself costs bytes; create it first
    engine.gc();
    const before = engine.stats().live;
    engine.resetPeak();
    engine.evaluate('keep = new Uint8Array(1024);');
    // The watch logged JSalloc:1036 when this allocation failed: a 12-byte buffer header.
    assert.equal(engine.stats().largestRequest, 1036);
    engine.gc();
    assert.equal(engine.stats().live - before, 1076); // plus the 40-byte Uint8Array object
    engine.evaluate('keep = null;');
    engine.gc();
    assert.equal(engine.stats().live, before);
    engine.dispose();
  });

  it('tracks peak and largest request, and resets them', async () => {
    const engine = await Engine.create({ blockLimit: 0 });
    engine.resetPeak();
    const base = engine.stats();
    engine.evaluate('(function () { var t = new Uint8Array(10000); })();');
    engine.gc();
    const s = engine.stats();
    assert.ok(s.peak - base.live >= 10000);
    assert.ok(s.largestRequest >= 10000);
    assert.ok(s.live - base.live < 1000);
    engine.resetPeak();
    assert.equal(engine.stats().peak, engine.stats().live);
    assert.equal(engine.stats().largestRequest, 0);
    engine.dispose();
  });

  for (const variant of ['lowmem', 'default'] as const) {
    it(`counts value stack growth as an engine request, not the largest request (${variant})`, async () => {
      const engine = await Engine.create({ variant, blockLimit: 0 });
      engine.resetPeak();
      // join pushes every element onto the value stack: it grows far beyond the 2,000-character result.
      engine.evaluate('var s = new Array(2001).join("x");');
      const s = engine.stats();
      assert.ok(s.largestEngineRequest > 8000, `engine request ${s.largestEngineRequest}`);
      assert.ok(s.largestRequest >= 2000 && s.largestRequest < 2100, `largest request ${s.largestRequest}`);
      engine.resetPeak();
      assert.equal(engine.stats().largestEngineRequest, 0);
      engine.dispose();
    });
  }

  for (const variant of ['lowmem', 'default'] as const) {
    it(`keeps data intact through allocation churn (${variant})`, async () => {
      // Mixed sizes freed in pseudo-random order, growing arrays and strings: exercises the allocator's
      // splitting, merging and in-place growth (lowmem has its own arena allocator).
      const engine = await Engine.create({ variant });
      const before = engine.stats().live;
      const result = engine.evaluate(
        `(function () {
          var seed = 7, slots = [], grow = [], text = '';
          function rnd(n) { seed = (seed * 1103515245 + 12345) % 2147483648; return seed % n; }
          for (var round = 0; round < 3000; round++) {
            var i = rnd(64), size = 1 + rnd(round % 10 === 0 ? 3000 : 200);
            var a = new Uint8Array(size);
            for (var k = 0; k < size; k++) a[k] = (i + k) & 255;
            slots[i] = a;
            grow.push(round);
            if (grow.length > 400) grow = [];
            text += String.fromCharCode(97 + rnd(26));
            if (text.length > 500) text = '';
          }
          for (var j = 0; j < 64; j++) {
            var s = slots[j];
            if (!s) continue;
            for (var m = 0; m < s.length; m++) if (s[m] !== ((j + m) & 255)) return 'slot ' + j + ' corrupted at ' + m;
          }
          return 'ok';
        })()`,
        { kind: 'expression' },
      );
      assert.equal(result, 'ok');
      assert.equal(engine.evaluate('[1, 2, 3].join()', { kind: 'expression' }), '1,2,3');
      engine.gc();
      assert.ok(engine.stats().live - before < 40 * 1024);
      assert.equal(engine.stats().refused, 0);
      engine.dispose();
    });
  }

  it('refuses allocations above the heap limit; scripts see an error', async () => {
    const engine = await Engine.create();
    engine.setHeapLimit(engine.stats().live + 32 * 1024);
    const held = engine.evaluate(`
      var held = [], err = null;
      try { while (held.length < 100) held.push(new Uint8Array(4000)); } catch (e) { err = e; }
      [held.length, err instanceof Error];`);
    const [count, failed] = held as [number, boolean];
    assert.ok(count >= 7 && count <= 8, `held ${count}`); // 4,052 B each in 32 KB, less overheads
    assert.equal(failed, true);
    const s = engine.stats();
    assert.ok(s.refused > 0);
    assert.ok(s.failed > 0);
    engine.setHeapLimit(undefined);
    assert.equal(engine.evaluate('held.push(new Uint8Array(4000))'), count + 1);
    engine.dispose();
  });

  it('counts a request as failed only when every attempt is refused', async () => {
    const engine = await Engine.create();
    const make = engine.evaluate(
      '(function (n) { try { return new Uint8Array(n).length; } catch (e) { return e.name; } })',
      { asRef: true },
    ) as JsRef;
    // Objects that refer to themselves: only a mark-and-sweep GC frees them.
    engine.evaluate('for (var i = 0; i < 200; i++) { var o = { i: i }; o.self = o; } 0');
    engine.setHeapLimit(engine.stats().live + 1000);
    assert.equal(engine.call(make, [3000]), 3000);
    const s = engine.stats();
    assert.ok(s.refused > 0, 'the first attempt is refused');
    assert.equal(s.failed, 0, 'the GC before a retry frees enough');
    engine.setHeapLimit(engine.stats().live + 1000);
    assert.equal(engine.call(make, [3000]), 'Error');
    assert.equal(engine.stats().failed, 1);
    make.release();
    engine.dispose();
  });

  it("does not count a GC's own failed requests", async () => {
    const engine = await Engine.create();
    const make = engine.evaluate(
      '(function (n) { try { return new Uint8Array(n).length; } catch (e) { return e.name; } })',
      { asRef: true },
    ) as JsRef;
    // Objects with spare room in their property tables: an emergency GC compacts them, which asks for new,
    // smaller tables before it frees the old ones, and goes on without them if it cannot have them.
    engine.evaluate(
      'var held = []; for (var i = 0; i < 20; i++) { var o = {}; for (var k = 0; k < 30; k++) o["k" + k] = k;' +
        ' for (k = 5; k < 30; k++) delete o["k" + k]; held.push(o); } 0',
    );
    // A request over the block limit fails on every attempt, each retry after an emergency GC.
    engine.setHeapLimit(engine.stats().live + 200);
    assert.equal(engine.call(make, [5000]), 'Error');
    assert.equal(engine.stats().failed, 1);
    make.release();
    engine.dispose();
  });

  describe('call depth', () => {
    it('is at most 96 calls in lowmem, as on the watch', async () => {
      const source = 'var d = 0; function r() { d++; r(); } try { r(); } catch (e) { d += " " + e.name; } d';
      const lowmem = await Engine.create();
      // The program is the first call.
      assert.equal(lowmem.evaluate(source), '95 RangeError');
      lowmem.dispose();
      const stock = await Engine.create({ variant: 'default' });
      assert.match(String(stock.evaluate(source)), /^\d{3,} RangeError$/);
      stock.dispose();
    });
  });

  // Measured on a watch with calibration/stack-probe (2026-12-16): Duktape 2.1.1 grows the value stack
  // in steps of 128 entries of 8 bytes.
  it('grows the value stack in steps of 1,024 bytes in lowmem, as on the watch', async () => {
    const engine = await Engine.create();
    // Each join asks more than the one before, so the largest refused request is its request.
    const refused = (n: number) => {
      engine.evaluate(`try { new Array(${n + 1}).join('x'); } catch (e) {}`);
      return engine.stats().largestOversize;
    };
    assert.deepEqual([refused(501), refused(601), refused(2000)], [5120, 6144, 17408]);
    engine.dispose();
  });

  describe('block limit', () => {
    it('is the watch limit in lowmem and none in default', async () => {
      const lowmem = await Engine.create();
      assert.equal(lowmem.blockLimit, WATCH_BLOCK_LIMIT);
      lowmem.dispose();
      const stock = await Engine.create({ variant: 'default' });
      assert.equal(stock.blockLimit, 0);
      assert.equal(stock.evaluate('new Uint8Array(8000).length'), 8000);
      stock.dispose();
    });

    it('refuses larger requests; scripts see an error', async () => {
      const engine = await Engine.create();
      assert.equal(engine.evaluate('new Uint8Array(4084).length'), 4084); // 4,096 B with its header
      assert.equal(engine.stats().oversize, 0);
      const failed = engine.evaluate('try { new Uint8Array(4085); false; } catch (e) { e instanceof Error; }');
      assert.equal(failed, true);
      const s = engine.stats();
      assert.equal(s.oversize, 11); // one attempt and 10 retries, as the watch logs
      assert.equal(s.failed, 1);
      assert.equal(s.largestOversize, 4097);
      assert.equal(s.refused, 0);
      engine.setBlockLimit(undefined);
      assert.equal(engine.evaluate('new Uint8Array(4085).length'), 4085);
      engine.dispose();
    });

    // Measured on a watch with calibration/block-limit (2026-12-14).
    it('stops growing arrays, strings and objects where the watch does', async () => {
      const engine = await Engine.create();
      const grow = (setup: string, step: string) =>
        engine.evaluate(`${setup} var n = 0; try { for (;;) { ${step} n++; } } catch (e) {} n;`);
      assert.equal(grow('var a = [];', 'a.push(n);'), 502);
      assert.equal(grow("var s = '';", "s += 'x';"), 4083);
      assert.equal(grow('var o = {};', "o['k' + n] = n;"), 309);
      assert.equal(engine.stats().largestOversize, 4540);
      engine.dispose();
    });
  });

  it('holding a few references does not grow the heap', async () => {
    const engine = await Engine.create();
    engine.evaluate('var objs = []; for (var i = 0; i < 40; i++) objs.push({});');
    engine.gc();
    const before = engine.stats().live;
    const refs: JsRef[] = [];
    for (let i = 0; i < 40; i++) refs.push(engine.evaluate(`objs[${i}]`, { asRef: true }) as JsRef);
    engine.gc();
    assert.equal(engine.stats().live, before);
    for (const r of refs) r.release();
    engine.dispose();
  });

  it('lowmem is smaller than default', async () => {
    const lowmem = await Engine.create({ variant: 'lowmem' });
    const stock = await Engine.create({ variant: 'default' });
    const app = 'var data = []; for (var i = 0; i < 100; i++) data.push({ a: i, s: "item" + i });';
    const delta = (e: Engine) => {
      e.gc();
      const b = e.stats().live;
      e.evaluate(app);
      e.gc();
      return e.stats().live - b;
    };
    assert.ok(delta(lowmem) < delta(stock));
    lowmem.dispose();
    stock.dispose();
  });

  it('grows wasm memory without corrupting values', async () => {
    const engine = await Engine.create({ variant: 'default' }); // lowmem caps buffers at 64 KB
    const big = new Uint8Array(32 * 1024 * 1024).fill(7); // larger than the initial 16 MB wasm memory
    engine.set(engine.global, 'big', big);
    assert.equal(engine.evaluate('big.length + big[12345]'), 32 * 1024 * 1024 + 7);
    engine.dispose();
  });
});

describe('disposal', () => {
  it('rejects use after dispose', async () => {
    const engine = await Engine.create();
    engine.dispose();
    assert.throws(() => engine.evaluate('1'), /disposed/);
  });
});
