# suuntoplus-sandbox

Runs built SuuntoPlus apps (`.fea`) in the watch's JavaScript engine, Duktape 2.7.0 compiled to WebAssembly,
and measures their memory. Usable from TypeScript (tests, simulators) and as a command.

**Unofficial.** Not affiliated with or endorsed by Suunto. SuuntoPlus is a trademark of Suunto.

Status: early development. Apps run their callbacks, resources, timers and template scripts; nothing is
rendered, and BLE is not simulated. See [PLAN.md](PLAN.md).

## Command line

```
npx suuntoplus-sandbox app.fea --ticks 60 --resource Activity/Move/-1/HeartRate/Current=140
```

Runs the app (a `.fea`, or `.dev` for device apps, as built by the SuuntoPlus Editor) through onLoad,
onExerciseStart, getUserInterface, the scripts of the template it names (without rendering), 60 seconds of
evaluate, timers and subscriptions, onExerciseEnd and getSummaryOutputs, and prints:

- memory at checkpoints: bytes held after GC, the peak since the previous checkpoint, the largest single block
- per callback and script (template scripts, timers, subscriptions): calls, errors, peak, largest block,
  allocations
- growth per tick over the second half of the run (a leak indicator)
- outputs, trace/systemEvent output, resources the app read that had no value, and the watch functions the
  app called that are approximated or not simulated yet

All figures are above the baseline (the engine and the watch's native functions). `--memory-limit <bytes>` runs
with a heap budget; `--json <file>` writes everything as JSON. `--help` lists all options.

`--breakdown` adds what the memory consists of, after load, with the view open and at the last tick:

```
What the app holds (bytes above the baseline, after GC)
  kind                 loaded     view   tick 30
  function code         2,688   13,844    13,844
  buffers                   0    4,170     4,170
  objects                 272    2,504     2,504
  ...
Functions by source (tick 30): t.xml onLoad 11,700, main.js 2,892, t.xml build 416
Largest items (tick 30):
  function code   3,736   t.xml onLoad, function 10
  buffers         3,616   Float32Array(891)
  function code   2,308   main.js, function 3
```

Functions are named by where their code was compiled from and their place in it (function 3 is the third
function in the minified source). `--gc-after-callbacks` runs a full GC after every callback: whether the
watch does is not known, so running with and without it gives the range for peaks.

## App API

```ts
import { App } from 'suuntoplus-sandbox';

const app = await App.load('app.fea', {
  resources: { '/Activity/Current/Speed': 3.2, '/Activity/Move/-1/HeartRate/Current': (ms) => 120 + (ms / 1000) % 20 },
  memoryLimit: 32 * 1024,
});
app.call('onLoad');
app.call('onExerciseStart');
app.openView('t');           // template scripts: onLoad, onActivate, canvas builds, outputFormat scripts
for (let t = 0; t < 60; t++) app.tick(); // one second: resources, evaluate, timers, subscriptions
app.pressButton('up');       // the view's onClick handler
app.resources.set('/Activity/Current/Speed', 4.1);
console.log(app.outputs(), app.checkpoint('steady'), app.memory().callbacks.evaluate);
app.dispose();
```

- `App.load` takes a path, bytes, or a package from `readFea`. Options: `variant`, `memoryLimit` (app bytes
  above the baseline), `resources` (values or functions of the simulated time), `inputs`, `storage` (over
  `data.jsn`), `startTime` (for `/Dev/Time`), `canvasSize`.
- `call(callback, eventId?)` runs a callback through the minified dispatcher, only if main.js implements it.
  Work it causes (subscriptions, `$.get` callbacks, events put to `/Zapp/{zapp_index}/Event`) runs after it.
- `tick(seconds?)` advances the simulated clock: time-dependent resources, evaluate, timers that are due.
- `resources` feeds manifest inputs, `$.get` and `$.subscribe`; `missingResources()` lists paths read without a
  value. `setInput`/`getInput`/`getOutput`/`outputs()` use manifest names. `app.storage` is the localStorage.
- `openView(template)`, `pressButton(name, event?)`, `closeView()` run template scripts without rendering.
- `breakdown(top?)` tells what the app holds now: bytes by kind, function bytes by source, the largest items.
  With `breakdown: true` every checkpoint has one. `gcAfterScripts: true` runs a full GC after every script.
- `checkpoint(label)` and `memory()` give the figures the command prints. `app.log` has trace/systemEvent
  output, script errors and calls to functions that are approximated or not simulated.
- `runDefaultScenario(app, { ticks })` is the command's scenario.

Simulated: `$` (`get`, `put`, `subscribe`, `unsubscribe`), `setTimeout`/`setInterval` and their clear functions
on the simulated clock, `localStorage`, `evalFile`, `control(target, 'REFRESH')`, `trace`, `systemEvent`.
Approximated: `translate` returns its text, `formatValue` the plain value. The other functions of the
SuuntoPlus reference (`setText`, `setStyle`, `next`, ...) are stubs that log the call.

## Engine API

```ts
import { Engine } from 'suuntoplus-sandbox';

const engine = await Engine.create({ variant: 'lowmem', heapLimit: 64 * 1024 });
engine.defineFunction(engine.global, 'trace', (msg) => console.log('trace:', msg));
const before = engine.stats().live;
engine.evaluate('var data = new Uint8Array(4000); trace("loaded");');
engine.gc();
console.log(engine.stats().live - before); // bytes the script keeps alive
engine.dispose();
```

- `evaluate(source, { kind })` compiles a `program`, a `functionBody` (returns the function) or an `expression`.
- Values cross the boundary as copies: primitives, arrays, plain objects, `Uint8Array`. Functions, and anything
  requested with `asRef: true`, come back as a `JsRef`; release it when done, it keeps the value alive.
- `call`, `get`, `set` work on references. `engine.global` is the global object.
- `defineFunction(target, name, fn)` installs a host function. Host functions can call back into the engine.
- `stats()` gives live bytes, peak, blocks, allocation counts, the largest request and refused allocations
  (requested sizes, allocator overhead excluded). `resetPeak()`, `gc()`, `setHeapLimit()`, `layout()`.
- `heapWalk()` lists every string, object and buffer with its bytes, a description and, for functions and
  code, the source it was compiled from (the `name` given to `evaluate`).

Variants: `lowmem` (default) is Duktape's low-memory configuration with 16-bit heap pointers and 4-byte
alignment, the closest known match to the watch (its buffer headers match the watch's to the byte). Its heap
is one 256 KB arena, which those pointers can address. `default` is Duktape's stock configuration, an upper
bound. Both are 32-bit builds with 8-byte values.

## Development

Requires Node 22+.

```
npm install
npm run typecheck
npm test
npm run build
```

The built WebAssembly (`wasm/`) is committed, so the above needs no C toolchain. To rebuild it after changing
`native/`:

```
git clone --depth 1 https://github.com/emscripten-core/emsdk.git .toolchain/emsdk
.toolchain/emsdk/emsdk install 7.0.3 && .toolchain/emsdk/emsdk activate 7.0.3
npm run fetch-duktape
npm run build-wasm
```

Versions are pinned in `scripts/versions.mjs`; CI rebuilds `wasm/` and fails if it differs from the committed files.

Test apps are in `test/apps/`; their built packages in `test/fixtures/` are committed. After changing a test app,
rebuild them with `npm run build-fixtures` (needs the SuuntoPlus Editor extension in VS Code).

## License

MIT, see [LICENSE](LICENSE). The engine is Duktape (MIT, Copyright (c) 2013-present by Duktape authors).
