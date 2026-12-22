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

// No regular expression literals, as on the watch: the compiler treats one as a syntax error. Turning
// off DUK_USE_REGEXP_SUPPORT would do the same, but the prebuilt built-in tables need its functions.
const REGEXP_PATCHES = [
  ['\tcase DUK_TOK_REGEXP: {\n#if defined(DUK_USE_REGEXP_SUPPORT)', '\tcase DUK_TOK_REGEXP: {\n#if 0'],
];

// The value stack as Duktape 2.1.1 (the watch's) sizes it, which no config option gives: 128 entries to
// start with, 64 kept spare on function entry (2.7.0: 32), and every resize rounded up past the next
// multiple of 128 entries, as 2.1.1 computes it. 2.1.1 also shrinks it when a function returns with 256 or
// more entries unused; 2.7.0 shrinks it only in a mark-and-sweep, so these patches leave that alone.
const VALSTACK_PATCHES = [
  ['#define DUK_VALSTACK_INITIAL_SIZE 96U', '#define DUK_VALSTACK_INITIAL_SIZE 128U'],
  ['#define DUK_VALSTACK_INTERNAL_EXTRA 32U', '#define DUK_VALSTACK_INTERNAL_EXTRA 64U'],
  [
    '\tnew_size = min_size;\n#endif',
    '\tnew_size = (min_size / 128U + 1U) * 128U;\n#endif',
  ],
  [
    '\tDUK_UNREF(snug);\n\tshrink_bytes = reserve_bytes;',
    '\tDUK_UNREF(snug);\n\tshrink_bytes = (reserve_bytes / sizeof(duk_tval) / 128U + 1U) * 128U * sizeof(duk_tval);',
  ],
];

// Counts a request that fails even after Duktape's GC retries (native/engine.c). Not every request makes
// the same number of attempts: one started by a voluntary GC skips the first.
const FAILED_REQUEST_PATCHES = [['alloc', 'size'], ['realloc', 'newsize'], ['realloc_indirect', 'newsize']].map(
  ([fn, size]) => {
    const from = `"duk_heap_mem_${fn}() failed even after gc, alloc size %ld", (long) ${size}));\n`;
    return [from, `${from}\tsandbox_request_failed(heap);\n`];
  },
);

// Counts strings (native/engine.c): flags the allocation of a string's block, and reports its free.
const STRING_PATCHES = [
  [
    '\t\tres = (duk_hstring *) DUK_ALLOC(heap, sizeof(duk_hstring) + blen + 1);\n',
    '\t\tsandbox_string_next = 1;\n\t\tres = (duk_hstring *) DUK_ALLOC(heap, sizeof(duk_hstring) + blen + 1);\n' +
      '\t\tsandbox_string_next = 0;\n',
  ],
  [
    '#endif\n\tDUK_FREE(heap, (void *) h);\n}\n\nDUK_INTERNAL void duk_heap_free_heaphdr_raw',
    '#endif\n\tsandbox_string_freed();\n\tDUK_FREE(heap, (void *) h);\n}\n\n' +
      'DUK_INTERNAL void duk_heap_free_heaphdr_raw',
  ],
];

/** Variant name -> text spliced into duk_config.h at its override marker, and [old, new] edits of duktape.c. */
const VARIANTS = {
  lowmem: {
    overrides: readFileSync(join(ROOT, 'native', 'config', 'lowmem.h'), 'utf8'),
    patches: [...REGEXP_PATCHES, ...VALSTACK_PATCHES, ...FAILED_REQUEST_PATCHES, ...STRING_PATCHES],
  },
  default: { overrides: '', patches: [...REGEXP_PATCHES, ...FAILED_REQUEST_PATCHES, ...STRING_PATCHES] },
};

/** Copies Duktape's `file` into `dir` with each [old, new] edit applied; throws unless each old text occurs once. */
function copyPatched(file, dir, patches) {
  let text = readFileSync(join(DUK, file), 'utf8');
  for (const [from, to] of patches) {
    const at = text.indexOf(from);
    if (at < 0 || text.indexOf(from, at + 1) >= 0) throw new Error(`patch target not found once in ${file}: ${from}`);
    text = text.slice(0, at) + to + text.slice(at + from.length);
  }
  writeFileSync(join(dir, file), text);
}

function writeConfig(dir, { overrides, patches }) {
  mkdirSync(dir, { recursive: true });
  const marker = '/* __OVERRIDE_DEFINES__ */';
  copyPatched('duk_config.h', dir, [[marker, marker + '\n' + overrides]]);
  copyFileSync(join(DUK, 'duktape.h'), join(dir, 'duktape.h'));
  copyPatched('duktape.c', dir, patches);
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
for (const [name, variant] of Object.entries(VARIANTS)) {
  const dir = join(CFG, name);
  writeConfig(dir, variant);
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
