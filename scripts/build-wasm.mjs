// Builds native/engine.c into one WebAssembly module per engine variant, in wasm/.
//
//   node scripts/build-wasm.mjs
//
// Needs Duktape (node scripts/fetch-duktape.mjs) and Emscripten: `emcc` from the EMCC environment
// variable, else .toolchain/emsdk, else PATH. The output is committed, so package users need neither.
import { spawnSync } from 'node:child_process';
import { copyFileSync, existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join, relative, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { DUKTAPE_VERSION, EMSCRIPTEN_VERSION } from './versions.mjs';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const DUK = join(ROOT, 'vendor', `duktape-${DUKTAPE_VERSION}`, 'src');
const OUT = join(ROOT, 'wasm');
const CFG = join(ROOT, 'vendor', 'build-config');

function findEmcc() {
  if (process.env.EMCC) return process.env.EMCC;
  const emcc = process.platform === 'win32' ? 'emcc.exe' : 'emcc';
  const local = join(ROOT, '.toolchain', 'emsdk', 'upstream', 'emscripten', emcc);
  return existsSync(local) ? local : 'emcc';
}

/** Variant name -> text spliced into duk_config.h at its override marker. */
const VARIANTS = {
  lowmem: readFileSync(join(ROOT, 'native', 'config', 'lowmem.h'), 'utf8'),
  default: '',
};

function writeConfig(dir, overrides) {
  mkdirSync(dir, { recursive: true });
  const cfg = readFileSync(join(DUK, 'duk_config.h'), 'utf8');
  const marker = '/* __OVERRIDE_DEFINES__ */';
  if (!cfg.includes(marker)) throw new Error('override marker not found in duk_config.h');
  writeFileSync(join(dir, 'duk_config.h'), cfg.replace(marker, () => marker + '\n' + overrides));
  copyFileSync(join(DUK, 'duktape.h'), join(dir, 'duktape.h'));
  copyFileSync(join(DUK, 'duktape.c'), join(dir, 'duktape.c'));
}

function run(cmd, args) {
  const r = spawnSync(cmd, args, { encoding: 'utf8', cwd: ROOT });
  if (r.error) throw r.error;
  if (r.status !== 0) {
    process.stderr.write(r.stdout + r.stderr);
    throw new Error(`${cmd} failed with exit code ${r.status}`);
  }
  return r.stdout + r.stderr;
}

if (!existsSync(join(DUK, 'duktape.c'))) {
  throw new Error(`Duktape not found in ${DUK}; run node scripts/fetch-duktape.mjs`);
}
const emcc = findEmcc();
const version = /(\d+\.\d+\.\d+)/.exec(run(emcc, ['--version']))?.[1];
if (version !== EMSCRIPTEN_VERSION) {
  console.warn(`warning: emcc ${version}, but wasm/ is built with ${EMSCRIPTEN_VERSION}; output may differ`);
}

mkdirSync(OUT, { recursive: true });
for (const [name, overrides] of Object.entries(VARIANTS)) {
  const dir = join(CFG, name);
  writeConfig(dir, overrides);
  const t0 = Date.now();
  // Relative paths from the repo root: __FILE__ ends up in error messages of the default variant, and an
  // absolute path would make the output depend on where the repo is checked out.
  run(emcc, [
    '-O2', '-std=gnu99', '-w',
    `-ffile-prefix-map=${ROOT}${sep}=`,
    '-I', relative(ROOT, dir).split(sep).join('/'),
    'native/engine.c',
    '-o', `wasm/engine-${name}.mjs`,
    '-sMODULARIZE=1', '-sEXPORT_ES6=1', `-sEXPORT_NAME=createEngine`,
    '-sENVIRONMENT=node,web',
    '-sALLOW_MEMORY_GROWTH=1',
    '-sSTACK_SIZE=1MB',
    '-sSUPPORT_LONGJMP=wasm',
    '-sEXPORTED_FUNCTIONS=_malloc,_free',
    '-sEXPORTED_RUNTIME_METHODS=HEAPU8,UTF8ToString',
  ]);
  // Emscripten writes CRLF on Windows; normalize so builds match across platforms.
  const glue = join(OUT, `engine-${name}.mjs`);
  writeFileSync(glue, readFileSync(glue, 'utf8').replace(/\r\n/g, '\n'));
  for (const file of [glue, join(OUT, `engine-${name}.wasm`)]) {
    if (readFileSync(file).includes(ROOT)) {
      throw new Error(`${file} contains the checkout path ${ROOT}; it would not be reproducible`);
    }
  }
  console.log(`built wasm/engine-${name} (${((Date.now() - t0) / 1000).toFixed(1)} s)`);
}
// LICENSE.txt names AUTHORS.rst as the copyright holders; licenses/ covers the hash and PRNG algorithms.
const DIST = join(ROOT, 'vendor', `duktape-${DUKTAPE_VERSION}`);
mkdirSync(join(OUT, 'duktape', 'licenses'), { recursive: true });
const licenses = readdirSync(join(DIST, 'licenses')).map((f) => join('licenses', f));
for (const file of ['LICENSE.txt', 'AUTHORS.rst', ...licenses]) {
  copyFileSync(join(DIST, file), join(OUT, 'duktape', file));
}
