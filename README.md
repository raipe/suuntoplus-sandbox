# suuntoplus-sandbox

Runs built SuuntoPlus apps (`.fea`) in the watch's JavaScript engine, Duktape 2.7.0 compiled to WebAssembly,
and measures their memory. Usable from TypeScript (tests, simulators) and as a command.

**Unofficial.** Not affiliated with or endorsed by Suunto. SuuntoPlus is a trademark of Suunto.

Status: early development. Apps load and run their callbacks; resources, templates and BLE are not simulated
yet. See [PLAN.md](PLAN.md).

## Command line

```
npx suuntoplus-sandbox app.fea --ticks 60 --input hr=140
```

Runs the app (a `.fea`, or `.dev` for device apps, as built by the SuuntoPlus Editor) through onLoad,
onExerciseStart, getUserInterface, 60 × evaluate, onExerciseEnd and getSummaryOutputs, and prints:

- memory at checkpoints: bytes held after GC, the peak since the previous checkpoint, the largest single block
- per callback: calls, errors, peak, largest block, allocations
- growth per tick over the second half of the run (a leak indicator)
- outputs, trace/systemEvent output, and the watch functions the app called that are not simulated yet

All figures are above the baseline (the engine and the watch's native functions). `--memory-limit <bytes>` runs
with a heap budget; `--json <file>` writes everything as JSON. `--help` lists all options.

## App API

```ts
import { App } from 'suuntoplus-sandbox';

const app = await App.load('app.fea', { inputs: { hr: 120 }, memoryLimit: 32 * 1024 });
app.call('onLoad');
app.call('onExerciseStart');
for (let t = 0; t < 60; t++) {
  app.setInput('hr', 120 + (t % 20));
  app.tick(); // evaluate
}
app.call('onEvent', 1);
console.log(app.outputs(), app.checkpoint('steady'), app.memory().callbacks.evaluate);
app.dispose();
```

- `App.load` takes a path, bytes, or a package from `readFea`. Options: `variant`, `memoryLimit` (app bytes
  above the baseline), `inputs`, `storage` (over `data.jsn`).
- `call(callback, eventId?)` runs a callback through the minified dispatcher, only if main.js implements it.
- `setInput`/`getInput`/`getOutput`/`outputs()` use manifest names. `app.storage` is the localStorage.
- `checkpoint(label)` and `memory()` give the figures the command prints. `app.log` has trace/systemEvent
  output, callback errors and calls to functions that are not simulated yet.
- `runDefaultScenario(app, { ticks })` is the command's scenario.

Simulated so far: `localStorage` (`getItem`, `setItem`, `getObject`, `setObject`), `evalFile`, `trace`,
`systemEvent`. The other functions of the SuuntoPlus reference, and `$`, are stubs that log the call.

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

Variants: `lowmem` (default) is Duktape's low-memory configuration, the closest known match to the watch;
`default` is Duktape's stock configuration, an upper bound. Both are 32-bit builds with 8-byte values.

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
