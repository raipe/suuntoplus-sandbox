# suuntoplus-sandbox

Runs built SuuntoPlus apps (`.fea`, or `.dev` for device apps) in Duktape, the watch's JavaScript engine,
compiled to WebAssembly, and measures their memory. Usable from TypeScript (tests, simulators) and as a command.

**Unofficial.** Not affiliated with or endorsed by Suunto. SuuntoPlus is a trademark of Suunto.

Status: Apps run their callbacks, resources, timers, the scripts of their templates and BLE (`appConn`, with a
simulated peripheral, a real device, or a recorded session); nothing is rendered. The figures are close to the watch's but not calibrated against it: see
[How close to the watch](#how-close-to-the-watch). Plans are in [PLAN.md](PLAN.md).

## Install

Requires Node 22 or later. Not on npm yet: install the package attached to a
[GitHub release](https://github.com/raipe/suuntoplus-sandbox/releases),

```
npm install https://github.com/raipe/suuntoplus-sandbox/releases/download/v0.1.0/suuntoplus-sandbox-0.1.0.tgz
```

or build it from source (see [Development](#development)).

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

### BLE devices

Device apps talk to a simulated peripheral by default. To use a real one, install the optional
[webbluetooth](https://www.npmjs.com/package/webbluetooth) package (prebuilt for Windows, macOS and Linux) and
record a session, then replay it as often as you like:

```
npx suuntoplus-sandbox hr.dev --ble-device any --ticks 60 --record hr-trace.json
npx suuntoplus-sandbox hr.dev --ticks 60 --ble-replay hr-trace.json
```

- `--ble-device <name|id>` connects to the device with that name or id, or with `any` to the first one that
  matches the app's search parameters, and runs in real time: `--ticks` are seconds, Ctrl+C ends early.
- Web Bluetooth only gives access to services named before connecting. Services in the app's search
  parameters and 16-byte arrays found in its code are declared; declare others with `--ble-service <uuid>`.
  If the app registers one that is not declared, it gets 108 and the log says which UUID to add.
- `--record <file>` writes every request and event with its time. `--ble-replay <file>` plays it back on the
  simulated clock: answers to the app's requests at once, notifications and disconnects at their recorded
  time after the connect. Where the app does something the recording lacks, the log says so and the
  simulated peripheral answers.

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
  `data.jsn`), `startTime` (for `/Dev/Time`), `utcOffset` (for `/Dev/Time/LocalTime` and
  `/Dev/Time/LocalTime/Min`), `canvasSize`.
- `call(callback, eventId?)` runs a callback through the minified dispatcher, only if main.js implements it.
  Work it causes (subscriptions, `$.get` callbacks, events put to `/Zapp/{zapp_index}/Event`) runs after it.
- `tick(seconds?)` advances the simulated clock to the next whole second: time-dependent resources, BLE events
  that are due, evaluate, timers that are due. `advance(ms)` moves it within a second (timers and BLE only);
  `nextTimerDue()` says when the next timer fires.
- `resources` feeds manifest inputs, `$.get` and `$.subscribe`; `missingResources()` lists paths read without a
  value. `setInput`/`getInput`/`getOutput`/`outputs()` use manifest names. `app.storage` is the localStorage.
- `openView(template)`, `pressButton(name, event?)`, `closeView()` run template scripts without rendering.
  `app.ui` records what the view asks its display to show, without drawing it: `formats` (what each eval
  shows, in document order: an `outputFormat` script's result, or the input's value and its formatted
  text), `texts` and `styles` (from `setText` and `setStyle`, by target), `takeCommands()` (`navigate`,
  `next`, `previous`, ... since the last call) and `canvases` (the drawing calls of each canvas build,
  with the drawing state).
- `formats` (option) are the named value formats (`Count_Threedigits`, `Speed_Threedigits`, ...) for evals
  and `formatValue`, as a `FormatSpec`: per format an input unit and, for metric and imperial, ranges
  with a limit, a unit and decimals or a duration pattern. No formats are included in this package. `unitSystem`
  (`metric` or `imperial`) picks the units and sets `/Settings/Unit/UnitsMode`. `Formatter` formats values with them
  directly.
- `breakdown(top?)` tells what the app holds now: bytes by kind, function bytes by source, the largest items.
  With `breakdown: true` every checkpoint has one. `gcAfterScripts: true` runs a full GC after every script.
- `checkpoint(label)` and `memory()` give the figures the command prints. `app.log` has trace/systemEvent
  output, script errors and calls to functions that are approximated or not simulated.
- `ble` is the simulated peripheral behind `appConn` (the default): `ble.notify(charId, bytes)` sends a
  notification (106) if the app has enabled them (`ble.notifying(charId)`), `ble.writes` lists what the app
  wrote, `ble.disconnect({ stayAway })` and `ble.comeBack()` take the device away and back, and
  `ble.failNext(op)` makes the next `connect`, `register`, `enableNotifications`, `read` or `write` fail.
  `ble.connected` and `ble.characteristics()` (charId, service and characteristic UUIDs, whether notifying,
  last value) show what the app has connected and registered.
- `peripheral` (option) puts another device behind `appConn`: anything that implements `Peripheral`
  (requests and events as plain data). `WebBluetoothPeripheral(bluetooth, { services })` is a real device
  through a Web Bluetooth `Bluetooth` (the browser's `navigator.bluetooth`, or one from the webbluetooth
  package in Node); `RecordingPeripheral(inner)` records a session as a trace (`trace()`, `formatTrace`);
  `ReplayPeripheral(parseTrace(text))` plays one back.
- `runDefaultScenario(app, { ticks })` is the command's scenario. `runRealtime(app, { seconds, signal })` and
  `runDefaultScenarioRealtime(app, { ticks, signal })` run in real time, for real devices.

Simulated: `$` (`get`, `put`, `subscribe`, `unsubscribe`), `setTimeout`/`setInterval` and their clear functions
on the simulated clock, `localStorage`, `evalFile`, `control(target, 'REFRESH')`, `trace`, `systemEvent`, and
`appConn` (`connect`, `regUuid`, `enaCharNotf`, `readChar`, `writeChar` with at most 20 bytes), answered after the
calling script, with disconnects (101, then the watch's own reconnect: 100) and failures (112, 108, 110, 103,
105). Notifications the app has not enabled are dropped; ones longer than 124 bytes (the watch's MTU 127 − 3)
are delivered and logged.
Approximated: `translate` returns its text; `formatValue` with a format it does not know (no `formats`
given, or one not in them) returns the plain value. Recorded in `app.ui` for a display:
`setText`, `setStyle`, `navigate`, `next`, `previous`, `first`, `last`, `open`, `close`, `select`, and the canvas
drawing calls. The other functions of the SuuntoPlus reference (`getStyle`, `playIndication`, ...) are stubs
that log the call.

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

## How close to the watch

Suunto does not document the watch's JavaScript engine or its memory, and apps cannot read the memory figures
on the watch, so the sandbox is built from what can be observed:

- **Engine**: Duktape, which the watch's logs name; the version is assumed to be 2.7.0, the latest release.
  `lowmem` is Duktape's low-memory configuration with 16-bit fields and pointers. Its buffer headers match the
  watch's to the byte: the watch logs the size of an allocation that fails, and `Uint8Array(1024)` asks for
  1,036 bytes on both. Other structures are assumed to match too.
- **Measured here, not on the watch**: bytes the app holds, peaks, the largest block. These are Duktape's
  requested sizes; the watch's allocator adds its own overhead per block, which is not known.
- **Not known**: how much heap an app gets (the watch shares it with the firmware's own scripts and other
  apps; estimates from watch logs and forum tests are around 28-37 KB), whether the firmware runs a GC
  between callbacks (`--gc-after-callbacks` gives the lower bound), and how the watch's allocator fragments:
  it needs contiguous free space, so a large block can fail while enough memory is free in total.
- **Not simulated**: rendering (template scripts run, elements are not drawn), more than one BLE connection,
  the accelerometer, `translate`, and the `auto` and `timediff` formats. In named formats, the `!` pattern
  specifier has no effect and a value beyond the last range uses the last range; whether the watch does
  the same is not known. With a real BLE device, the computer's Bluetooth stack stands in for the
  watch's: MTU, timing and how a device is chosen differ.
- **Assumed for BLE**: a connect keeps searching until a device is found; two search parameters must both
  match; registrations and enabled notifications survive a reconnect; failed reconnect attempts are not shown
  to the app.

Treat the figures as a close estimate for comparing versions of an app and finding what takes memory, and
test on a watch before relying on an app.

**Help calibrate**: when an app runs out of memory on a watch, the system event log has lines like
`ERR DUKTAPE : JSalloc:1036`. If you can share such a line with the app (or the sandbox's report for it) and
the watch model, please open an issue: each one shows how the sandbox's sizes compare with the watch's.

## Development

Requires Node 22.18 or later: the tests and the command run the TypeScript sources directly.

```
npm install
npm run typecheck
npm run lint
npm test
npm run build
```

`npm pack` after `npm run build` makes the package that goes with a release.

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
