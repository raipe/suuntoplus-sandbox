// Runs scripts in every engine variant and prints memory per step.
//
//   node prototype/run.mjs [script.js ...]     (default: the samples plus a few real apps)
//
// Each script is evaluated in turn in one heap. After each: peak during the step, then two GCs and live bytes.
import { spawnSync } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import { basename, dirname, join, relative, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const HERE = dirname(fileURLToPath(import.meta.url));
const BUILD = join(HERE, 'build');
const VARIANTS = ['default', 'lowmem'];
const APPS = resolve(HERE, '..', '..');

const defaultScripts = [
  join(HERE, 'samples', 'sanity.js'),
  join(HERE, 'samples', 'u8arrays.js'),
  join(HERE, 'samples', 'small-objects.js'),
  join(APPS, 'suunto-sky-map', 'app', 'main.js'),
  join(APPS, 'suuntoplus-cgm', 'suuntoplus', 'main.js'),
  join(APPS, 'GlucoseTrace', 'watch', 'main.js'),
].filter(existsSync);
const scripts = process.argv.length > 2 ? process.argv.slice(2).map((p) => resolve(p)) : defaultScripts;
const label = (p) => basename(dirname(p)) + '/' + basename(p);

async function runWasm(variant) {
  const t0 = performance.now();
  const { default: factory } = await import(pathToFileURL(join(BUILD, `spjs-${variant}.mjs`)).href);
  const out = [];
  const M = await factory({ print: (s) => out.push(s), printErr: (s) => out.push('[err] ' + s) });
  const api = {
    init: M.cwrap('spjs_init', 'number', ['number']),
    evalBuf: M.cwrap('spjs_eval', 'number', ['number', 'number', 'string']),
    error: M.cwrap('spjs_error', 'string', []),
    gc: M.cwrap('spjs_gc', null, []),
    resetPeak: M.cwrap('spjs_reset_peak', null, []),
    setLimit: M.cwrap('spjs_set_limit', null, ['number']),
    stat: M.cwrap('spjs_stat', 'number', ['number']),
    layout: M.cwrap('spjs_layout', 'string', []),
    destroy: M.cwrap('spjs_destroy', null, []),
  };
  const evalFile = (path) => {
    const bytes = readFileSync(path);
    const p = M._malloc(bytes.length);
    M.HEAPU8.set(bytes, p);
    const rc = api.evalBuf(p, bytes.length, label(path));
    M._free(p);
    return rc === 0 ? null : api.error();
  };
  const tReady = performance.now();
  if (api.init(0) !== 0) throw new Error('heap creation failed');
  const steps = [{ label: 'engine', live: api.stat(0), peak: api.stat(1) }];
  for (const path of scripts) {
    api.resetPeak();
    const before = api.stat(0);
    const err = evalFile(path);
    const peak = api.stat(1);
    api.gc();
    steps.push({ label: label(path), live: api.stat(0), peak, before, maxReq: api.stat(5), err });
  }
  const tRun = performance.now();

  // Budget check: a fresh heap with 32 KB of room above the engine baseline.
  api.destroy();
  api.init(0);
  api.setLimit(api.stat(0) + 32 * 1024);
  const oomErr = evalFile(join(HERE, 'samples', 'oom.js'));
  const refused = api.stat(6);
  api.destroy();
  return {
    layout: JSON.parse(api.layout()), steps, out, oomErr, refused,
    ms: { instantiate: tReady - t0, run: tRun - tReady },
  };
}

function runNative(variant) {
  const exe = join(BUILD, `spjs-native-${variant}` + (process.platform === 'win32' ? '.exe' : ''));
  if (!existsSync(exe)) return null;
  const r = spawnSync(exe, scripts.map((p) => relative(process.cwd(), p).replace(/\\/g, '/')), { encoding: 'utf8' });
  const json = r.stdout.split('\n').find((l) => l.startsWith('{"layout"'));
  return json ? JSON.parse(json) : null;
}

const pad = (s, n) => String(s).padStart(n);
const results = {};
for (const v of VARIANTS) results[v] = await runWasm(v);
const native = { default: runNative('default'), lowmem: runNative('lowmem') };

console.log('\n== Layout (bytes)');
const keys = ['arch', 'packedTval', 'ptr', 'tval', 'propvalue', 'hstring', 'hobject', 'harray', 'hcompfunc', 'hdecenv', 'hbufobj', 'hbufferFixed', 'activation', 'heap'];
const cols = [...VARIANTS.map((v) => ['wasm ' + v, results[v].layout]), ...Object.entries(native).filter(([, n]) => n).map(([v, n]) => ['native ' + v, n.layout])];
console.log(pad('', 13) + cols.map(([n]) => pad(n, 20)).join(''));
for (const k of keys) console.log(pad(k, 13) + cols.map(([, l]) => pad(l[k], 20)).join(''));

console.log('\n== Live bytes added by each step (after GC); peak above the step start in brackets');
const all = [...VARIANTS.map((v) => ['wasm ' + v, results[v].steps]), ...Object.entries(native).filter(([, n]) => n).map(([v, n]) => ['native ' + v, n.steps])];
console.log(pad('', 34) + all.map(([n]) => pad(n, 22)).join(''));
const nSteps = all[0][1].length;
for (let i = 0; i < nSteps; i++) {
  const row = all.map(([, steps]) => {
    const s = steps[i];
    if (i === 0) return pad(s.live.toLocaleString('en-US'), 22);
    const prev = steps[i - 1].live;
    const cell = (s.live - prev).toLocaleString('en-US') + ' [' + (s.peak - prev).toLocaleString('en-US') + ']';
    return pad((s.err || s.ok === false ? '! ' : '') + cell, 22);
  });
  console.log(pad(all[0][1][i].label, 34) + row.join(''));
}

console.log('\n== Errors and script output');
for (const v of VARIANTS) {
  const errs = results[v].steps.filter((s) => s.err).map((s) => `${s.label}: ${s.err}`);
  console.log(`${v}: ${[...results[v].out, ...errs].join(' | ') || '(none)'}`);
}

console.log('\n== 32 KB budget above the engine baseline, 4,000-byte Uint8Arrays until refused');
for (const v of VARIANTS) console.log(`${pad(v, 15)}: ${results[v].out.find((s) => s.startsWith('oom')) || results[v].oomErr} (allocations refused: ${results[v].refused})`);

console.log('\n== Time (ms)');
for (const v of VARIANTS) console.log(`${pad(v, 15)}: instantiate ${results[v].ms.instantiate.toFixed(0)}, run ${results[v].ms.run.toFixed(0)}`);
