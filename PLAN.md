# Plan: suuntoplus-sandbox

Runs a built SuuntoPlus app (`.fea`) in Duktape compiled to wasm32, as close to the watch as practical,
and measures its JavaScript memory. Usable as a TypeScript library (tests, simulators such as the
SuuntoPlus Editor) and as a small CLI. UI simulation is a separate project.

## Goals

- **Input is the `.fea`**: the minified `main.js` the watch runs, not the source.
- **Memory first**: live bytes and peaks per callback, breakdown by kind, largest blocks, leaks, heap-budget (OOM) runs.
- **Resource API**: set input and resource values from the host, read outputs.
- **TypeScript**: typed API, ESM, Node 22+ and browser/webview (the wasm runs in both).
- **No native toolchain for users**: the `.wasm` ships in the npm package.

## What a `.fea` contains (Editor 1.45.0, build library 2.1.23)

| File | Content |
|---|---|
| `main.js` | `// <mask>` line, top-level `var`s, then `return function(_e,_,_d){ if(2===_e){...} ... }` |
| `manifest.jsn` | compact manifest: `in`, `out`, `template`, `usage`, ... |
| `t.xml` (per template) | compiled template; scripts inside (uiView `onLoad`, handlers) |
| `ext*.js` | `function(...){...}` expressions loaded by `evalFile('{file_path}/extN.js')` |
| `data.jsn` | initial localStorage, if the app has one |

- `<mask>` is the sum of implemented event ids: evaluate 1, onLoad 2, onLap 4, onAutoLap 8, onInterval 16,
  onPoolLength 32, onExerciseStart 128, onExercisePause 256, onExerciseContinue 512, onExerciseEnd 1024,
  onActivityChange 2048, getUserInterface 4096, getSummaryOutputs 8192, onEvent 16384, onAccelerometer 32768,
  getLapInfo 65536 (from the build library's `javascript/minifier.js`).
- `_` is one Array: the manifest `in` values at `[0..p-1]`, then the `out` values at `[p..p+s-1]`. `_d` is the onEvent id.
- The runtime compiles `main.js` as a function body, calls it once, and keeps the returned dispatcher.

## Architecture

One package, `suuntoplus-sandbox` (GitHub first, npm later). Folders are layers, not packages:

```
native/          C source and configs for the wasm build (Duktape 2.7.0, allocator, heap walk, native bridge)
scripts/         build scripts (wasm build, Duktape download)
wasm/            built .wasm + Emscripten glue, shipped in the package
src/engine/      generic layer: Engine class (create heap, compile, call, stats, snapshot). Knows nothing of SuuntoPlus.
src/runtime/     SuuntoPlus layer: .fea reader, manifest, dispatcher, `_` array, callbacks, resources, natives
                 ($, localStorage, evalFile, setTimeout, trace, systemEvent, ...), template scripts, memory checkpoints
src/cli.ts       the `suuntoplus-sandbox` command (package.json "bin")
src/index.ts     public API
```

### Engine (C → wasm)

- Variants: `lowmem` (default; closest to the watch) and `default` (upper bound).
- **Native bridge**: C natives forward calls to a JS host function (Emscripten import). Values cross the boundary
  as a compact binary encoding that C decodes straight onto the Duktape value stack. This avoids JSON strings
  in the JS heap, which would show up in peaks the watch doesn't have.
- **Allocator modes**: counting (default) and budget (limit + a simple embedded-style allocator over a fixed
  arena, to model fragmentation and the oversize single-block limit).
- **Heap walk**: Duktape is compiled in as source, so the walk can traverse the internal heap lists and
  attribute bytes to strings, objects, functions (bytecode), scopes, property tables, buffers.
- **Build**: `build.mjs` locally; GitHub Actions with a pinned emsdk builds the release `.wasm`.

### Runtime (TypeScript)

Sketch:

```ts
import { loadApp } from 'suuntoplus-sandbox';

const app = await loadApp('skymap01-q.fea', { engine: 'lowmem', heapLimit: 48 * 1024 });
app.inputs.set('utc', 1_796_500_000);                     // manifest `in` by name
app.inputs.set('loc', { latitude: 601699000, longitude: 249384000 });
app.resources.set('/Dev/Time/Tick10hz', 0);               // $.get / $.subscribe values
app.storage.setItem('skyloc', '60.17,24.94');

app.call('onLoad');
app.call('onExerciseStart');
const ui = app.call('getUserInterface');                  // { template: 't' }
for (let t = 0; t < 60; t++) app.tick();                  // resource updates, evaluate, timers
app.call('onEvent', 1);

app.outputs.get('s');
app.memory.checkpoint('steady');
const report = app.memory.report();                       // live, peaks, by kind, largest blocks, churn
```

- `call(name)` runs one callback (only if its bit is in the mask), refreshes `_` from inputs first, and records
  the peak during the call.
- `tick()` = scenario hooks, resource changes, `evaluate`, timers, then a checkpoint.
- Natives not yet implemented are recorded as calls, return `undefined`, and appear in the report.
- Logs: `trace`, `systemEvent`, uncaught errors, refused allocations.

### CLI

`suuntoplus-sandbox <app.fea>` runs the default scenario (onLoad, onExerciseStart, getUserInterface, N × evaluate,
onExerciseEnd, getSummaryOutputs) and prints a memory table. `--json` for machine output.
Later: `--scenario file.js`, and an app directory instead of a `.fea` (built through the Editor's build library).

## Milestones

1. **Engine** (done 2026-12-06): `native/engine.c`, `src/engine/`, tests, CI with a reproducibility check of `wasm/`.
2. **Load and run a `.fea`** (done 2026-12-06): zip reader, manifest, dispatcher, `_`, callbacks, inputs/outputs,
   checkpoints, localStorage + `data.jsn`, `evalFile`, logged stubs for other natives, CLI default scenario.
3. **Resources and natives**: `$`, timers, `translate`/`formatValue`, input values from resources; resource
   catalogue with default values. Template scripts from `t.xml` compiled and run without UI, so their memory counts.
4. **Memory detail**: heap-walk breakdown, largest blocks, churn per tick, leak slope, budget mode.
5. **Calibration**: compare with numbers from a real watch (logs, memory-pool resources).

Later: BLE (`appConn`), accelerometer.

## Decisions

- **Built wasm is committed** (`wasm/`), so installing from GitHub needs no toolchain. Emscripten 7.0.3 and
  Duktape 2.7.0 are pinned in `scripts/versions.mjs`; CI checks the committed files match a clean build (2026-12-06).
- **Test apps are our own** (`test/apps/`), built into committed `.fea` fixtures with the Editor's build
  library (`npm run build-fixtures`), so tests need no Editor (2026-12-06).
- **Runtime assumptions** (2026-12-06): inputs and outputs start as 0; main.js's outer function is dropped after
  it returns the dispatcher; `_` keeps its identity; growth per tick is measured over the second half of a run.
- **Node 22+** (2026-12-06): 18 and 20 are end of life; 22 runs the TypeScript tests directly.

- **Template scripts** are compiled and run (without UI) so their memory is counted (2026-12-06).
- **Name**: `suuntoplus-sandbox`, one package; GitHub first, npm maybe later (2026-12-06).
- **License**: MIT. Duktape is MIT too; its license must ship with the `.wasm` (2026-12-06).

## Measurements so far

From the prototype (2026-12-05) and the engine tests: bytes kept after GC, wasm32 vs the same config built
natively for 64-bit.

| Script | wasm lowmem | native 64-bit lowmem | ratio |
|---|---|---|---|
| Engine baseline | 24,623 | 38,449 | |
| sky-map `main.js` (source form) | 4,810 | 6,870 | 0.70 |
| cgm `main.js` (source form) | 538 | 842 | 0.64 |
| GlucoseTrace `main.js` (source form) | 10,848 | 14,864 | 0.73 |

- `Uint8Array(4000)` costs exactly 4,068 B in lowmem, the same as matram's Race S measurement.
- The 0.64-0.73 ratios match the 0.66-0.74 that sp-mem reports for its 32-bit estimate.

Built packages (shipped, minified main.js), default scenario, lowmem, 2026-12-06. Bytes above the baseline.

| App | main.js | loaded | steady | highest peak |
|---|---|---|---|---|
| sky-map | 1,490 B | 3,973 | 4,365 | 13,410 (first evaluate: evalFile of the ephemeris) |
| cgm | 837 B | 2,455 | 2,455 | 7,393 (evaluate; garbage piles up between ticks) |
| GlucoseTrace | 4,131 B | 12,931 | 13,137 | 19,746 (onLoad) |

Findings to follow up:
- **GC timing matters.** The cgm app holds 2.5 KB but its peak climbs to 7.4 KB because garbage from each tick
  waits for Duktape's voluntary GC. Whether the firmware forces a GC between callbacks is unknown (milestone 5).
- **Engine blocks in "largest block".** evaluate's ~1 KB largest block is likely the value stack growing, not app
  data. Milestone 4 should separate engine blocks from app blocks.
- Device apps (`.dev`) load, but need `appConn` (BLE) to do anything.

## Open questions

- **Engine fidelity**: is Duktape's `low_memory` config plus 16-bit fields the watch build? Needs watch data.
