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

The API is in the README (App API); how loading, events, time and views work is described at the top of
`src/runtime/app.ts`.

### CLI

`suuntoplus-sandbox <app.fea>` runs the default scenario (onLoad, 10 s in the start menu, onExerciseStart, getUserInterface and its view, N seconds,
onExerciseEnd, getSummaryOutputs) and prints a memory table. `--json` for machine output.
Later: `--scenario file.js`, and an app directory instead of a `.fea` (built through the Editor's build library).

## Milestones

1. **Engine** (done 2026-12-06): `native/engine.c`, `src/engine/`, tests, CI with a reproducibility check of `wasm/`.
2. **Load and run a `.fea`** (done 2026-12-06): zip reader, manifest, dispatcher, `_`, callbacks, inputs/outputs,
   checkpoints, localStorage + `data.jsn`, `evalFile`, logged stubs for other natives, CLI default scenario.
3. **Resources and natives** (done 2026-12-06): resource store (values or functions of simulated time) feeding
   inputs, `$.get`/`put`/`subscribe`; event queue (subscriptions, callbacks, `/Zapp/{zapp_index}/Event`,
   `/Activity/Trigger`); timers on a simulated clock; `translate`/`formatValue` approximated; template scripts
   (uiView onLoad/onActivate/onDeactivate, canvas `build`, `outputFormat` scripts, button handlers) run
   without UI; `control(..., 'REFRESH')`. Not done: a resource catalogue with default values (moved to later;
   the report lists the resources an app read without a value instead).
4. **Memory detail** (done 2026-12-06): heap walk in the engine (every string, object and buffer, with its
   bytes and a description; compiled code tagged with its source and place); breakdown above the baseline
   by kind and by source, with the largest items (`App.breakdown`, `--breakdown`); a GC
   after every callback for the lower bound of peaks (the default since 2026-12-23). Not done: churn per
   tick, a budget mode.
5. **Calibration** (open): no way yet to measure an app's memory on a watch. Tried on 2026-12-06 with a
   probe app (since removed):
   - Apps cannot read the memory pool resources (`/Ui/Script/MemoryPool/*`, `/Ui/MemoryPool/*`): `$.get` on
     them never calls its handler, `<eval>` shows nothing, and the log has `WRN WBAPI ... 429` lines.
   - Filling the heap until allocation fails is unsafe: the workout start menu, where apps already run,
     hung and the watch had to be rebooted. During the fills the firmware logged failed allocations of
     sizes the probe never asked for (1,068 and 1,796 B), so other JS on the watch seems to share the heap.
   - Filling also does not measure free bytes there: 32-byte blocks were still available when 1 KB blocks
     failed, and freeing ~13 KB gave back one 1 KB block. The allocator is limited by contiguous space.
   - The firmware logs each failed allocation (`ERR DUKTAPE : JSalloc:<bytes>`). A failed allocation's
     error reads `Error: 1`, as in the lowmem build (no verbose errors).
   - `Uint8Array(1024)`'s data asked for 1,036 B: a 12-byte buffer header. Only 16-bit heap pointers
     (`DUK_USE_HEAPPTR16`, pointer compression) with 4-byte alignment give that: flags 4, refcount 2, next 2,
     prev 2, padded to 12. With 32-bit pointers the header is 16 whatever the alignment, and with 8-byte
     alignment it pads to 16 anyway. lowmem now builds with both (see Decisions).
   - Also learned: `systemEvent` output appears as `EVT UI_FRAMEWORK : JS <text>`, its arguments run
     together, numbers with three decimals (`systemEvent('done ', 1)` logs `done 1.000`); `$.get` returns
     `true` and passes the value only to its handler. The sandbox now does the same.
   - There is no `Date`: `typeof Date` is `"undefined"` in a template script, and `Date.now()` there made the
     watch log `WRN UI_FRAMEWORK : JS elem[980001]._onLoad()`, its line for a template script that threw.
     The build tool rejects `Date` in main.js but not in ext files or templates. The sandbox removes it.
   Probed again on 2026-12-14 with the apps in `calibration/`, this time without filling the heap:
   - **A single allocation is capped at 4,096 B.** A larger request fails as `JSalloc:<bytes> oversize`
     however much is free, the same at exercise start, later in the exercise and from a template script.
     Measured in `block-limit`: `Uint8Array(4084)` is the longest (4,096 B), a pushed array stops at 502
     elements (next request 4,528 B), a string at 4,083 characters (4,097 B), an object at 309 properties
     (4,540 B), and `new Function` of 200 one-statement lines compiles but 400 fail (4,381 B). The sandbox's
     lowmem build makes exactly these requests (its first compile request over 4,096 B is 4,381 B, at 253
     statements). lowmem now refuses requests over 4,096 B too (see Decisions).
   - **At most 96 calls deep** (`scope-probe`, 2026-12-15). Recursion from `onExerciseStart` stopped after
     93 calls with an `Error` and a failed 4,160 B request. 2.1.1 keeps its calls in one array of 40 B
     entries that grows 8 at a time, so 4,160 B is 104 entries and the array cannot grow past 96: the 93
     calls plus `onExerciseStart` and the two functions above them. So the firmware calls an app callback
     with nothing below it on the call stack, and a function with many locals may run out of value stack
     before that. The sandbox (2.7.0 allocates each call separately) went 151 calls deep in the same app;
     lowmem now stops at 96 too (see Decisions).
   - Each failed request is logged 11 times: Duktape's allocation retries (one try, then 10 with an
     emergency GC first).
   - **The engine is Duktape 2.1.1** (`Duktape.version` 20101), not 2.7.0. `Duktape.env` is `"ROM"` and
     `Duktape` has only `env` and `version` (no `info`, `fin`, `gc`), so built-ins are probably in ROM and
     not in the heap. The request sizes above match 2.7.0's anyway.
   - **main.js and template scripts are strict code**: `this` in a plain call is `undefined`, assigning an
     undeclared variable throws a ReferenceError, `arguments.callee` throws a TypeError. The sandbox now
     compiles both as strict code.
   - **No `JSON`, `RegExp` or `Date`**, in main.js and in templates (`Date` checked in templates only;
     the build tool rejects it in main.js). Present: Math, Function, eval, TextEncoder, TextDecoder,
     ArrayBuffer, DataView, Float64Array, Uint8ClampedArray. Missing: Proxy, Reflect, Symbol, Promise, Map,
     CBOR, print, require. Errors carry a number as their message (`TypeError: 6`), `stack` is a string,
     `lineNumber` is missing. The sandbox now deletes the `JSON` and `RegExp` globals too. Regular expression
     literals do not work either (2026-12-16, below).
   - **The global object is the firmware's.** `new Function('return this;')()` (sloppy code) reaches it in
     both contexts, and its own properties are the same list there: the firmware UI's globals (`gc bFun
     setVis nvi osp nsto ... inExercise ... sfHr ... buildSummaryZoneGraph`, ~150 names), none of the
     standard built-ins (probably inherited from a ROM global) and none of the app's natives (`$`,
     `evalFile`, ...) or variables. So `var`s in a template's `onLoad` are not globals on the watch, unlike
     in the sandbox. Apps share the global object with
     the firmware's own scripts, which fits the earlier sign that they share its heap.
   - `systemEvent` lines are cut after 53 characters of text. The sandbox now does the same.
   - **Each template load runs `onLoad` as a new strict function** (`scope-probe`, 2026-12-15): `this` is
     `undefined` and `arguments` an object. Its `var`s are visible to that load's `onActivate`,
     `onDeactivate` and `outputFormat` scripts (which can call functions defined in `onLoad`), but not to
     main.js, to the other template, or to the same template loaded again (each load starts from nothing).
     In `onActivate`, `this` is a number (980001, see 2026-12-16 below). The sandbox now does the same, except `this` (see Decisions).
   - **`unload('_cm')` switches the view** about a second later: `getUserInterface` is called again and the
     returned template loaded and activated. The old view's `onDeactivate` is not called. The sandbox now
     does the same, right after the script that called `unload`.
   - An `outputFormat` script runs twice right after its view activates, then once a second. The sandbox
     now does the same.
   - The firmware's global `gc` is a script function of 2 parameters (`function () { [ecmascript code] }`),
     not a native one, so it is probably the UI's own helper, not a garbage collector. Not called.
   Probed on 2026-12-16 with `calibration/stack-probe` on a Vertical:
   - **No regular expressions.** A regular expression literal does not compile (`SyntaxError: 5`), in
     main.js and in a template script alike. A main.js with one would not load. The sandbox now
     refuses them too (see Decisions).
   - **The value stack is 2.1.1's**: 8 B per entry (packed values, as in lowmem), grown in steps of 128
     entries (1,024 B), with 64 entries kept spare on function entry. Every refused request was a multiple
     of 1,024 B (5,120, 6,144, 9,216, 17,408), and 100 more elements asked 1,024 B more. So the value stack
     can hold at most 512 entries (4,096 B): `new Array(n + 1).join('x')` works up to n = 400 (sandbox
     432) and `Math.max.apply` passes at most 343 arguments (sandbox 377). The 32 more in the sandbox were
     2.7.0's smaller spare (32 entries), and its lowmem grew the value stack to exactly what it needed, so it
     counted up to 1 KB less for it than the watch holds. lowmem now sizes it as 2.1.1 does (see Decisions):
     join 399, apply 345, and refused requests of the same sizes as the watch's. The `join` finding below
     holds on the watch.
   - **`this` in `onActivate` and `onDeactivate` is the number 980001**, the number in the firmware's
     `elem[980001]._onLoad()` warning, so probably the view's element id. The sandbox now does the same.

   Where apps A, B and C (see Measurements) run out of memory in the sandbox (2026-12-16, re-run on
   2026-12-17 with the 2.1.1 value stack): lowmem, default scenario with `--exercise-resources`,
   `--memory-limit` (bytes above the baseline) in 32 B steps. A run counts as ok when the CLI exits 0: no
   callback error and no allocation request that failed after all its retries.

   | App | fails below | ok, then fails again | ok from | peak without a limit |
   |---|---|---|---|---|
   | A | 34,248 | 34,248-34,792; fails 34,824-35,144 | 35,176 | 35,176 |
   | B | 5,536 | 5,536-5,568; fails 5,600-5,632 | 5,664 | 5,661 |
   | C | 22,728 | 22,728-22,888; fails 22,920-22,984 | 23,016 | 22,972 |

   - **GC timing does not change where an app fails.** A GC after every callback gave the same results: a failed
     allocation first runs an emergency GC, which frees what a GC after each callback would have. It changes
     the peaks reported, not the memory an app needs. Fragmentation could change this; the sandbox has none.
   - **Failure is not monotonic in the limit.** A lower limit makes the emergency GC run earlier, and an
     emergency GC also compacts objects: in A, 348 B less was live after the first tick (first run). So an app can run
     in a heap slightly smaller than one where it fails. The "ok from" column is what an app needs.
   - **A refused allocation is not yet a failure**: the GC before a retry often frees enough (B: 411,345
     refused attempts in one run, no failed request). The CLI now fails a run only for a request that
     failed after every retry (2026-12-17); before, it failed on any refusal.
   - **An app can fail without errors or wrong outputs.** At B 5,600 and C 22,952 one request failed, and
     each app caught the error in its BLE setup, logged its own error line and retried later. A first
     version of this table, which looked only at errors and outputs, counted those runs as ok. B also
     fails silently at lower limits: no error, its outputs stay `undefined`.
   Probed on 2026-12-19 with `calibration/heap-fill` (removed on 2026-12-26: it froze the watch in both runs,
   and `heap-hold` measures what an app can keep) on the Vertical (software 2.50.28), filling the heap in
   one callback, the largest blocks first, and freeing it before the callback returned:
   - **`evaluate` runs in the start menu**, before `onExerciseStart`: the fill at the 30th `evaluate` ran
     about 30 s after the app was selected, with no exercise started. The default scenario now runs 10
     `evaluate` calls before `onExerciseStart` (`--menu-ticks`, 2026-12-20); the measurements above were
     made without them.
   - **About 84.6 KB was free for an app there.** The probe held 17 blocks of 4,096 B and then 9 of 1,024 B
     at once; the sandbox holds the same blocks from `--memory-limit 84604` up (`match.ts`). Apps A, B and
     C need 5.7-35.2 KB (table above), well below that. One measurement, in the start menu.
   - **The heap is fragmented**: with the same bytes the sandbox fits 19 blocks of 4,096 B and 1 of
     1,024 B. After the 17th large block, 9 KB was free but not in 4 KB pieces.
   - **A fill kills the watch even when the probe survives it.** Both runs froze and the watch had to be
     restarted. The first (down to 16 B blocks) froze while the heap was full, with failed requests of
     16-120 B the probe never made. The second (stopping at 1,024 B) froze about 5 s after the probe had
     logged and freed everything, with no failed request after it. The firmware allocates from the same
     heap while an app's callback runs, and seems to fail somewhere that is not logged. So 84.6 KB is what
     an app can take for a moment, not what it can hold; how much less is safe is not known.
   - On each failed request the firmware also logs `Zapp: releaseMemoryCb (exec. zapp)` and
     `Zapp: ReleaseMem -> None avail.`: it asks the running app to release memory, and there is none.
   - In the 1,024 B stage, 8 requests failed once, a 1,796 B request then failed 11 times, and the
     1,024 B request succeeded. The fills of 2026-12-06 failed the same 1,796 B. Possibly the emergency GC
     compacting a large object, such as the firmware's global object (~150 properties); a failure there
     only skips the compaction.
   Probed on 2026-12-20 with `calibration/heap-hold` on the same watch: the probe allocates a fixed amount
   in `onLoad` (4,096 B blocks and one smaller one), holds it until it is unloaded, and logs every minute.
   `match.ts` gives the smallest `--memory-limit` at which the sandbox runs the same package through the
   default scenario.

   | Held | Sandbox limit | On the watch |
   |---|---|---|
   | 60 KB | 64,692 | held: 2 min in the start menu, 16 min of exercise |
   | 65 KB | 69,892 | held, twice: 4.5 min of exercise, then 46 min with Maps opened |
   | 67.5 KB | 72,452 | unloaded in the start menu 1 s and 4 s after loading |
   | 70 KB | 75,084 | unloaded in the start menu 0-7 s after loading, 4 times |

   - **An app can hold 69.9-72.5 KB above the baseline** (sandbox units), on the Vertical with software
     2.50.28; 64.7 KB with margin (60 KB held). Apps A, B and C need 5.7-35.2 KB. The 84.6 KB of the fill
     is what an app can take for a moment, not keep.
   - **The firmware unloads an app that holds too much**, when its own UI runs short: `Zapp:
     releaseMemoryCb (exec. ui)`, the app disabled, `Zapp 3: ReleaseMem -> unload`. Nothing is shown: the
     app could be selected in the start menu and the exercise started without it. The fills froze the
     watch instead because memory ran out while the app's code was running (`exec. zapp`), when the app
     cannot be unloaded. An unload came as the watch began looking for its configured heart rate belt
     (`BLE Sensor Link ... Conn`; the belt was not on) and also with nothing else logged, so the
     firmware's own use varies by a few KB.
   - **The JS heap is 133,120 B.** Once, as the 70 KB probe loaded, the firmware logged `WRN UI_FRAMEWORK :
     JsTotMem 131272/133120`. With the app holding ~72 KB, the firmware's scripts and the other apps
     loaded then took ~59 KB. The watch face app (`zwwatc01`, "Vertical") is disabled when an app is
     selected and enabled again after the exercise.
   - **`onExerciseEnd` is called when the user disables an app in the start menu**, with no exercise
     started; not when the firmware unloads it for memory. Not modelled in the sandbox.
   - The CLI now compares an app's highest peak with this budget (`VERTICAL_BUDGET`, 2026-12-20): fits up
     to 64,692, too big from 72,452, close to the limit between. Next: the same probe on other watches.
   Probed on 2026-12-20 and 21 with small blocks (`BLOCK_BYTES` 64), to see what the watch spends per block
   that the sandbox does not count. Block counts are the sandbox's after GC, above the baseline; byte
   counts are `match.ts` limits (for 4,096 B blocks, of the earlier probe version that ran).

   | Held | Sandbox limit | Blocks | On the watch |
   |---|---|---|---|
   | 64 B Uint8Arrays, filled in `onLoad` | | | ran out after 331 blocks (~40.3 KB) |
   | 64 B strings, filled in `onLoad` | | | ran out after 497 blocks (~39.3 KB) |
   | 64 B strings, filled at the 30th `evaluate` in the start menu | | | ran out after 465 blocks (37.5 KB) |
   | 20 KB in 64 B strings | 27,144 | 403 | held: twice; the first run froze the watch (below) |
   | 24 KB in 64 B strings | 31,680 | 467 | held, 7.5 min of exercise with Maps opened |
   | 28 KB in 64 B strings | 36,392 | 531 | held, 6.5 min of exercise with Maps opened |
   | 32 KB in 64 B strings | 39,704 at 497 | 580 | ran out after 497 blocks in the start menu, froze |
   | 61 KB in 1,024 B strings | 69,050 (peak) | 156 at the peak | held: 3 min, then 22.5 min of exercise with Maps opened |
   | 65 KB in 4,096 B blocks (above) | 69,892 | ~116 | held |
   | 67.5 KB in 4,096 B blocks (above) | 72,452 | ~116 | unloaded |

   - **The watch spends about 65-87 B per block more than the sandbox counts.** With watch use = sandbox
     bytes + k x blocks, the runs that held stay below the ones that failed only for k from about 65 to 87
     B; at 76 B the held runs come to 76.7-78.7 KB and the failed ones to 81.3-83.8 KB. The fills' failure
     points were the real limit: the first fill to run out without the probe's own array growing (465)
     was close to the 497 of the others. An allocator header and the watch's Duktape 2.1.1 object layouts
     are possible causes; the measurements cannot tell them apart. Only 64 B and 4,096 B blocks were
     measured: whether k is the same for other sizes is not known.
   - **The byte-only budget is too optimistic for many small blocks**: 32 KB in 64 B strings, 39.7 KB in
     sandbox units, ran out where 4 KB blocks hold 69.9 KB. Sky Map (App A: peak 32,966 B, 298 blocks
     after GC) comes to about 55 KB at 76 B per block and runs on the watch.
   - **A fill that runs while the firmware's UI is busy can freeze the watch.** The first 20 KB run filled
     4 s after Maps closed, at the start of an exercise; the probe logged `ok` with no failed request, the
     app's display glitched and the watch UI froze about 30 s later. The second, filled in the start menu,
     held. The 64 B Uint8Array fill in `onLoad`, as the start menu was being built, glitched the display.
     The probe now holds at the 30th `evaluate` with `HOLD_AT` 'menu'; the exercise must start after it.
   - The CLI's verdict now counts blocks (2026-12-21): watch use = a checkpoint's peak + k x the blocks
     allocated at that peak (`peakBlocks`). With the 64 B and 4 KB runs, k = 61-81 B separated held from
     failed. The 1 KB run then held at 69,050 in 156 blocks, which needs k <= 64 against the 67.5 KB
     unload, and the 64 B fill needs k >= 67: no k separates them all. k = 67 B comes closest, with the
     most held (79,502, the 1 KB run) 150 B above the least that failed (79,352, the 67.5 KB unload), well
     within the few KB the firmware's own use varies. So one cost per block explains 64 B, 1 KB and 4 KB
     blocks; a cost proportional to size cannot explain the 64 B runs. When JsTotMem was logged during
     the 1 KB run (Maps opening), 128,996 of 133,120 B were in use. `VERTICAL_BUDGET`: k 67, fits 71,324
     (60 KB in 4 KB blocks), held 79,502, unloaded 79,352; too big only above both, so the 1 KB probe
     that held is close to the limit. The 32 KB string probe comes to 79,567, too big; Sky Map to 56,349,
     fits.
   - Each fill that ran out kept failing requests of the firmware for about 3 s (2,048, 1,796, 1,104, 248,
     68 B and others, each 11 times) and then froze the watch, even after the probe freed its blocks.

   Probed on 2026-12-22 with objects and 56 B strings (`BLOCK_KIND` 'object': `{ i, a, b }`, 2 blocks and
   ~80 B each in the sandbox; peaks and blocks as the CLI measures them):

   | Held | Peak | Blocks (strings) | On the watch |
   |---|---|---|---|
   | 300 objects | 28,565 | 699 (35) | held, 2.5 min of exercise with Maps opened |
   | 340 objects | 31,749 | 779 (35) | held, 3 min of exercise with Maps opened |
   | 400 objects | 36,549 | 899 (35) | held in the start menu (`JsTotMem 132392/133120`), unloaded as the exercise started; the app showed a black screen |
   | 600 strings of 56 B | 36,323 at 500 | 600 (536) | ran out after 500 in the start menu, froze |

   - **Strings cost more than other blocks.** At 67 B per block, 340 objects come to 83,942, far above
     what failed. 56 B strings failed where 64 B ones did (500 against 465-497), so the cost is not a
     size class that 64 B requests just miss (56 B + an 8 B header would fit 64 B). The sandbox now counts
     strings (a patch in Duktape's string allocation and free), and the fit over all 13 watch runs is
     76 B per string and 61 B per other block: the most held (79,991, the 1 KB strings) 927 B above the
     least that failed (79,064, 67.5 KB in 4 KB blocks). Pairs within 1.5 KB of that: 74-83 B per string
     with 45-62 B per other block. Why the watch spends that much per block is not known.
   - **An unload after the exercise started shows a black screen** where the app was.
   - On the watch a string asks for its length + 13 B: the last failed requests were 63 B for 64 B blocks
     and 55 B for 56 B blocks. The sandbox asks for 14 B more than the length.
   - `VERTICAL_BUDGET`: 76 B per string, 61 B per other block, fits 71,060 (60 KB in 4 KB blocks), held
     79,991, unloaded 79,064. 340 objects and the 1 KB strings come out close to the limit, 400 objects and
     the 56 B strings too big; Sky Map 56,220 (349 blocks, 131 strings), fits.

   Probed on 2026-12-26 with the current `heap-hold` in 4,096 B blocks, same watch and software. Watch use is the
   highest while the blocks are allocated:

   | `HOLD_BYTES`, `HOLD_AT` | Watch use | On the watch |
   |---|---|---|
   | 66560, `load` | 74,923 at the 15th block | ran out after 14 blocks, froze; restarted 77 s later |
   | 61440, `load` | 74,923 | held, 10 min, Maps opened |
   | 61440, `menu` | 74,923 | held, 7 min, Maps opened (`JsTotMem 131428/133120`) |

   - **What is available varies between runs**: the 15th block failed before the restart and fitted 3 minutes
     later, after it. Whether the firmware used more then or the heap was more fragmented is not known. To try:
     61440 with `menu` after several days without a restart.
   - `HOLD_AT` is now `menu` by default: `load` allocates while the watch builds the start menu.
   - `VERTICAL_BUDGET.unloaded` is now 74,923, the least that failed (was 79,064). No verdict changes, because
     an app is too big only above `held` (79,991) too. The costs per block were not refitted.

   Ideas: ask Suunto about a way to read the script heap (`JsTotMem` is logged at least sometimes); the
   firmware's `JSalloc` log lines when an app runs out of memory, compared with the sandbox's largest
   request.

6. **Real BLE devices** (done 2026-12-07): `appConn` over a `Peripheral` (simulated, Web Bluetooth, recording,
   replay), disconnects and failures, real-time mode; `--ble-device`, `--record`, `--ble-replay` (see
   Decisions). Checked on Windows 11 with a Polar H7 on 2026-12-08: connect, register, notifications on, 24
   heart rate notifications in 28 s, recorded and replayed (now the `hr-trace.json` fixture). On
   2026-12-12, with the strap unclipped or its battery out mid-session: notifications stopped, but no
   disconnect ever reached the app, not even with the strap paired and Windows showing the disconnect and
   the reconnect; no notifications came after the reconnect either. The strap's first notification also
   arrived before `startNotifications` resolved, and appConn dropped it; such notifications are now held
   until 109. With webbluetooth-rs patched (see Decisions), the battery test worked: 101 about 10 s after
   the last notification, 100 when the battery went back in, notifications again (now the
   `hr-disconnect-trace.json` fixture).
7. **First release** (open). Browser check done 2026-12-22: the built package (`dist/`) loaded as ES modules
   from a local server in headless Edge ran the engine, `counter` and `leaky` in both variants with the
   same baseline, peak, blocks, strings, outputs and verdict as Node, and `hrdevice.dev` against the
   `hr-trace.json` replay (`con=1, hr=61`, as the CLI test). Web Bluetooth with a real device was not
   tried in a browser. Can wait until after the release: the package's `"private": true`, publishing.
8. **Duktape 2.1.1 engine** (later). The watch runs Duktape 2.1.1, the sandbox 2.7.0. Memory on the watch
   has two parts: what Duktape asks for (how many blocks and their sizes: object layouts, property tables,
   string headers, bytecode, growth steps), which depends on its version and build options, and what
   Suunto's allocator spends on each block beyond that, which does not. The fitted costs (76 B per string,
   61 B per other block, milestone 5) lump the two together, and hold only for what was measured:
   strings, Uint8Arrays and small objects. A 2.1.1 variant built with the low-memory options would ask
   for what the watch's Duktape asks for, as far as the options match:
   - compare request sizes with the watch's: a string should ask for its length + 13 B (2.7.0: + 14), and
     the `JSalloc:` sizes of failed requests in the system event logs give more;
   - refit the cost per block against 2.1.1's requests: if it is then one figure for strings and objects
     alike, that is the allocator's;
   - count functions, arrays and bytecode at 2.1.1's sizes, which no probe has measured.
   Work: `native/engine.c` reads Duktape internals that changed after 2.1.1 (`ms_running`, the value
   stack, the string table); its patches (RegExp, value stack, failed requests, strings) need porting, and
   2.1.1's configure tooling is older. Answers the "Engine fidelity" open question.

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
- **License**: MIT. Duktape is MIT too; its license must ship with the `.wasm` (2026-12-06). It does, in
  `wasm/duktape/`, with `AUTHORS.rst` (the license's copyright holders) and Duktape's third-party notices
  (2026-12-14).
- **Pointer compression in lowmem** (2026-12-06): 16-bit heap pointers and 4-byte alignment, because the
  watch's buffer header (12 bytes) matches only that. Objects and buffers got smaller (a buffer's header by
  4 B, an object with one property by 16 B); strings did not, they keep a full next pointer. The heap is a
  256 KB arena (what 16-bit pointers / 4 can address) with a best-fit allocator of our own; the watch's
  allocator is unknown, so where fragmentation makes allocations fail is not modelled. Unbounded recursion
  now runs out of memory before Duktape's call depth limit, as on a ~130 KB watch heap (since 2026-12-15 the
  call depth limit below comes first).
- **Block limit in lowmem** (2026-12-14): requests over 4,096 B fail, as measured on a watch, after the
  heap is created (the watch's built-ins are in ROM, ours are not). On by default so that apps fail in the
  sandbox where they would on the watch; `blockLimit: 0` / `--block-limit 0` turns it off. Refusals are
  counted per attempt, as the watch logs them (11 per request); a request refused on every attempt fails
  the CLI run (exit code 1).
- **Call depth limit in lowmem** (2026-12-15): 96 calls, as measured on a watch, set at compile time
  (`DUK_USE_CALLSTACK_LIMIT`). On the watch it is the 4,096 B block limit on 2.1.1's call stack array; 2.7.0
  allocates each call separately, so the limit stands in for it. The error is a `RangeError` instead of the
  watch's `Error`.
- **Duktape patches** (2026-12-17): the build edits Duktape 2.7.0's source where no config option gives
  the watch's behaviour (`scripts/build-wasm.mjs`), and fails if an edit no longer applies. Both variants:
  a regular expression literal is a syntax error (turning off `DUK_USE_REGEXP_SUPPORT` would need
  Duktape's configure.py to drop the RegExp built-ins). lowmem: the value stack as 2.1.1 sizes it, 128
  entries to start with, 64 spare on function entry, every resize rounded up past a multiple of 128. Not
  copied: 2.1.1 also shrinks the value stack when a function returns with 256 or more entries unused,
  2.7.0 only in a mark-and-sweep, so after a deep call the sandbox may hold up to a few KB the watch has
  already given back. Memory above the baseline dropped by up to ~300 B (the baseline's value stack grew
  from 96 to 128 entries).
- **Template scope** (2026-12-15): each view load compiles its scripts into one strict function: the other
  scripts (onActivate, onDeactivate, buttons, canvas builds, outputFormat) are created first, as functions,
  then the onLoad code runs, so they share its scope even if it throws. How the firmware does it is not
  known; this gives the measured visibility. A script that does not compile is found by compiling each
  alone, then left out. `this` in onActivate and onDeactivate is 980001, as measured on the
  watch (2026-12-16); in button handlers it is `undefined` (not measured). `unload('_cm')` reloads the view after the current script, not a second later. Side effect: the
  view's scripts are now compiled functions held while it is open (before, programs compiled when they ran)
  and onLoad's scope lives as long as they do, so an open view holds more: 1-2 KB in the apps tried. How
  the watch holds them is not known.
- **Real BLE devices: record, then replay** (2026-12-07): a device app runs against a real device once, in real
  time, and the session is recorded; replaying it on the simulated clock gives repeatable tests and memory runs
  on real data without hardware. Chosen over a recorder without the app, which records only devices that stream
  once notifications are on, and need not match what the app does; running live needs the same parts anyway.
  For a VS Code simulator later: BLE and the App run in the extension host (a webview cannot use Web
  Bluetooth), requests and events are plain data, and the host chooses the device.
- **webbluetooth for BLE in Node** (2026-12-07): version 7.1.1 (napi-rs over the btleplug crate) has prebuilt
  binaries, Windows included, and scanned on Windows 11. A device is chosen with `deviceFound(device) =>
  boolean`; `requestDevice` rejects with "no devices found" after `scanTime` (10 s); only the filter's services
  and `optionalServices` are granted (all of them if both are empty). `@abandonware/noble` was ruled out: on
  Windows it needs a WinUSB dongle. An optional dependency, loaded only by `--ble-device`. Notifications
  work (Polar H7, 2026-12-08). Remote disconnects are never reported (2026-12-12): 7.1.1 fires
  `gattserverdisconnected` only from `gatt.disconnect()` and never subscribes to the native
  `AdapterEmitter.addDisconnect`, so `gatt.connected` stays true after the device is gone. The reconnect
  path in `ble-web.ts` had therefore never run against a real device. Subscribing alone did not help on
  Windows: the native `adapter()` makes a new btleplug Manager and Adapter on every call, and btleplug sends
  a peripheral's events only to the Adapter it came from, so the watched one never saw the disconnect. A
  patch that does both (one Adapter per process, and the subscription restored in `gatt.connect()`) made
  disconnects and reconnects work with the H7 (2026-12-12); to be offered upstream (thegecko/webbluetooth-rs).
  Until a release has it, real disconnects need the patched package.

## Measurements so far

Measured with three real apps that are not in this repo: A has a large template script and an ext file, B is
small, C has a large main.js.

From the prototype (2026-12-05) and the engine tests: bytes kept after GC, wasm32 vs the same config built
natively for 64-bit. Measured before pointer compression; lowmem's baseline is now 22,960.

| Script | wasm lowmem | native 64-bit lowmem | ratio |
|---|---|---|---|
| Engine baseline | 24,623 | 38,449 | |
| App A `main.js` (source form) | 4,810 | 6,870 | 0.70 |
| App B `main.js` (source form) | 538 | 842 | 0.64 |
| App C `main.js` (source form) | 10,848 | 14,864 | 0.73 |

- `Uint8Array(4000)` cost 4,068 B in lowmem then, the same as sp-mem's estimate; with pointer compression
  it is 4,052. On a Race S, seven fit and the eighth did not (matram, forum 15279), which is consistent with
  both but measures neither.
- The 0.64-0.73 ratios match the 0.66-0.74 that sp-mem reports for its 32-bit estimate.

Built packages (shipped, minified main.js), default scenario, lowmem, 2026-12-06, before pointer
compression. Bytes above the baseline.

| App | main.js | loaded | steady | highest peak |
|---|---|---|---|---|
| App A | 1,490 B | 3,973 | 4,365 | 13,410 (first evaluate: evalFile of the ephemeris) |
| App B | 837 B | 2,455 | 2,455 | 7,393 (evaluate; garbage piles up between ticks) |
| App C | 4,131 B | 12,931 | 13,137 | 19,746 (onLoad) |

With the template's scripts run (milestone 3), default scenario, 60 ticks, lowmem with pointer
compression, 2026-12-06:

| App | loaded | view open | tick 60 | after closing the view | highest peak |
|---|---|---|---|---|---|
| App A | 3,745 | 26,011 | 26,181 | 24,326 | 34,592 (evaluate) |
| App B | 2,291 | 2,684 | 2,684 | 2,684 | 7,014 (evaluate) |
| App C | 12,399 | 19,196 | 19,196 | 19,056 | 21,886 (evaluate) |

Pointer compression took 4-11% off these (App A 27,345 → 26,181 at tick 60, App C 20,100 → 19,196,
App B 2,892 → 2,684).

- **Template scripts can dominate.** App A's uiView onLoad (8 KB of source: star data and drawing code)
  holds about 23 KB, six times main.js. (Then its variables were globals and stayed after the view closed;
  since 2026-12-15 they go with the view.)

Breakdown (milestone 4), lowmem, with the view open:

| App | total | function code | function instances | strings | objects + arrays | buffers | functions by source |
|---|---|---|---|---|---|---|---|
| App A | 26,181 | 13,844 | 1,164 | 2,339 | 3,548 | 4,170 | t.xml onLoad 11,700, main.js 2,892 |
| App C | 19,196 | 12,972 | 1,124 | 2,452 | 1,528 | 464 | main.js 9,600, q.xml onLoad 4,392 |

- **Compiled code is the largest part**: half of App A's memory, two thirds of App C's. Bytecode is
  4 bytes per instruction, plus constants; it stays as long as the function can be called. Code that runs once (setup,
  tables built at load) costs its full size for the whole exercise unless it lives in an ext file.
- **Each function value also costs**: an instance (64 B for a one-argument function in lowmem), and, for
  functions used as values, a `prototype` object (36 B).

Findings to follow up:
- **GC timing matters.** App B holds 2.7 KB, but evaluate's peak climbs to 7.0 KB because garbage from
  each tick waits for Duktape's voluntary GC; with a GC after every callback it stays at 4.1 KB. Whether the
  firmware runs one is unknown (milestone 5). It changes the peak, not where an app runs out of memory
  (milestone 5, 2026-12-16). Since 2026-12-23 the sandbox runs one by default: closed views and other
  cyclic garbage had made an app that runs on the watch look too big.
- **Array.prototype.join grows the value stack.** `new Array(2001).join('x')` left ~16 KB held after the call:
  Duktape's value stack grew and is only shrunk by a mark-and-sweep GC. Joining large arrays may cost
  apps far more than the result string. Found while writing a calibration app. On the watch joining more than 400 elements fails outright
  (2026-12-16), so a join costs at most ~4 KB there.
- **Engine blocks in "largest block"** (fixed 2026-12-12). evaluate's ~1 KB largest block was the value stack
  growing, not app data. Value stacks and the string table are now reported apart ("engine block",
  `largestEngineRequest`). When an app runs out of memory on the watch, either kind can be the failed `JSalloc`.
- Device apps (`.dev`) run against a simulated BLE peripheral (`App.ble`), a real device, or a recorded trace.

## Open questions

- **BLE on the watch**, assumed in the sandbox and to check on a watch: does a connect keep searching until a
  device is found (112 only when a found device fails)? Must two search parameters both match? Do
  registrations and enabled notifications survive the automatic reconnect after 101, and does the app see
  failed reconnect attempts? Do 101 and 112 have charId -1, like 111 and 100?

- **Engine fidelity**: the watch runs Duktape 2.1.1 with ROM built-ins (2026-12-14). Is it `low_memory`
  with 16-bit fields and pointers?
  The buffer header matches it (12 bytes), and so do value stack entries (8 bytes, packed); other
  structures and the options that only change the engine's own baseline are unconfirmed.
