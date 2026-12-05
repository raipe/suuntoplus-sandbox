// Builds spjs.c into one wasm module per engine variant (and optionally a native binary for comparison).
//
//   node prototype/build.mjs [--native]
//
// Needs: Duktape 2.7.0 unpacked in vendor/duktape-2.7.0, emcc (EMCC env var, or .toolchain/emsdk),
// and for --native a gcc on PATH. Output goes to prototype/build/.
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, writeFileSync, copyFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = dirname(fileURLToPath(import.meta.url));
const ROOT = resolve(HERE, '..');
const DUK = join(ROOT, 'vendor', 'duktape-2.7.0', 'src');
const OUT = join(HERE, 'build');
const EMCC = process.env.EMCC || join(ROOT, '.toolchain', 'emsdk', 'upstream', 'emscripten',
  process.platform === 'win32' ? 'emcc.exe' : 'emcc');

const LOWMEM = readFileSync(join(HERE, 'native', 'config', 'lowmem.h'), 'utf8');

// name -> override text spliced into duk_config.h
const VARIANTS = {
  'default': '',
  'lowmem': LOWMEM,
};

function writeConfig(dir, overrides) {
  mkdirSync(dir, { recursive: true });
  const cfg = readFileSync(join(DUK, 'duk_config.h'), 'utf8');
  const marker = '/* __OVERRIDE_DEFINES__ */';
  if (!cfg.includes(marker)) throw new Error('override marker not found in duk_config.h');
  writeFileSync(join(dir, 'duk_config.h'), cfg.replace(marker, marker + '\n' + overrides));
  copyFileSync(join(DUK, 'duktape.h'), join(dir, 'duktape.h'));
  copyFileSync(join(DUK, 'duktape.c'), join(dir, 'duktape.c'));
}

function run(cmd, args) {
  const t0 = Date.now();
  const r = spawnSync(cmd, args, { stdio: 'inherit' });
  if (r.error) throw r.error;
  if (r.status !== 0) throw new Error(`${cmd} failed with exit code ${r.status}`);
  return Date.now() - t0;
}

if (!existsSync(join(DUK, 'duktape.c'))) throw new Error(`Duktape source not found in ${DUK}`);

for (const [name, overrides] of Object.entries(VARIANTS)) {
  const dir = join(OUT, 'cfg', name);
  writeConfig(dir, overrides);
  const ms = run(EMCC, [
    '-O2', '-std=gnu99', '-w',
    '-I', dir,
    join(HERE, 'native', 'spjs.c'),
    '-o', join(OUT, `spjs-${name}.mjs`),
    '-sMODULARIZE=1', '-sEXPORT_ES6=1', '-sENVIRONMENT=node,web',
    '-sALLOW_MEMORY_GROWTH=1',
    '-sSUPPORT_LONGJMP=wasm',
    '-sEXPORTED_FUNCTIONS=_malloc,_free',
    '-sEXPORTED_RUNTIME_METHODS=cwrap,UTF8ToString,HEAPU8',
  ]);
  console.log(`built spjs-${name} (${(ms / 1000).toFixed(1)} s)`);
}

if (process.argv.includes('--native')) {
  for (const name of ['default', 'lowmem']) {
    const dir = join(OUT, 'cfg', name);
    const exe = join(OUT, `spjs-native-${name}` + (process.platform === 'win32' ? '.exe' : ''));
    run(process.env.CC || 'gcc', ['-O2', '-std=gnu99', '-w', '-I', dir, join(HERE, 'native', 'spjs.c'), '-o', exe, '-lm']);
    console.log(`built ${exe}`);
  }
}
