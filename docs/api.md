# API

## App

```ts
import { App } from 'suuntoplus-sandbox';

const app = await App.load('app.fea', {
  resources: { '/Activity/Current/Speed': 3.2, '/Activity/Move/-1/HeartRate/Current': (ms) => 120 + (ms / 1000) % 20 },
  memoryLimit: 32 * 1024,
});
app.call('onLoad');
app.call('onExerciseStart');
app.openUserInterface();     // getUserInterface, then its template's scripts: onLoad, onActivate, canvas
                             // builds, outputFormat scripts
for (let t = 0; t < 60; t++) app.tick(); // one second: resources, evaluate, timers, subscriptions
app.pressButton('up');       // the view's onButtonEvent and onClick handlers
app.resources.set('/Activity/Current/Speed', 4.1);
console.log(app.outputs(), app.checkpoint('steady'), app.memory().callbacks.evaluate);
app.dispose();
```

### Loading

- `App.load` takes a path, bytes, or a package from `readFea`. Options: `variant`, `memoryLimit` (app bytes
  above the baseline), `blockLimit` (as for `Engine.create`), `resources` (values or functions of the simulated
  time), `inputs`, `storage` (over `data.jsn`), `startTime` (for `/Dev/Time`), `utcOffset` (for
  `/Dev/Time/LocalTime` and `/Dev/Time/LocalTime/Min`), `display`.
- `display` is the watch's display ID, default `q`. It sets the canvas size, and whether the watch has app
  settings: on the UI1 displays `s`, `m` and `l`, `localStorage` is not declared, `data.jsn` is ignored, and
  `storage` values are an error. `DISPLAYS` lists the displays with their size and UI version; `findDisplay(id)`
  returns one, and throws for an unknown ID.
- `formats` (option) are the named value formats (`Count_Threedigits`, `Speed_Threedigits`, ...) for evals
  and `formatValue`, as a `FormatSpec`: per format an input unit and, for metric and imperial, ranges
  with a limit, a unit and decimals or a duration pattern. No formats are included in this package. `unitSystem`
  (`metric` or `imperial`) picks the units and sets `/Settings/Unit/UnitsMode`. `Formatter` formats values with them
  directly.
- `css` (option) are the display's CSS texts, in the order they apply, for `getStyle`. No CSS is included in this
  package.

### Running

- `call(callback, eventId?)` runs a callback through the minified dispatcher, only if main.js implements it.
  Work it causes (subscriptions, `$.get` callbacks, events put to `/Zapp/{zapp_index}/Event`) runs after it.
- `tick(seconds?)` advances the simulated clock to the next whole second: time-dependent resources, BLE events
  that are due, evaluate, timers that are due. `advance(ms)` moves it within a second (timers and BLE only);
  `nextTimerDue()` says when the next timer fires.
- `resources` feeds manifest inputs, `$.get` and `$.subscribe`; `usedResources()` lists the paths the
  app has read so far, and `missingResources()` those without a value. `exerciseResources()` gives values for
  common resources: a steady run. `watchResources(startTime?)` gives values for what the watch knows with or
  without an exercise, such as steps, weather and sunrise.
  `setInput`/`getInput`/`getOutput`/`outputs()` use manifest names. `app.storage` is the localStorage.
- `runDefaultScenario(app, { ticks, menuTicks })` is the command's scenario (`menuTicks`: seconds in the
  start menu before onExerciseStart, default 10). `runRealtime(app, { seconds, signal })` and
  `runDefaultScenarioRealtime(app, { ticks, signal })` run in real time, for real devices.

### Views

- `openView(template)`, `pressButton(name, event?)`, `closeView()` run template scripts without rendering.
  `pressButton` runs the button's `onButtonEvent(target, targetData)` with the event's code as `targetData`
  (`target` is `undefined`), then the event's own handler, and returns whether there was either.
  `openUserInterface()` calls `getUserInterface` and opens the template it names (an error is logged if the
  package has none by that name), and returns its result.
  `tap(index)` runs the `onTap` of an element: the number `index`, from 0, of those that have one, in document
  order. It returns whether there was one to run; in a view with `touchEnabled="false"` there is none.
  `setViewMode(mode)` changes what `translate('[viewMode]')` returns (0 full, 1 low power, 2 preview; at load,
  the `viewMode` option) and, if a view is open, opens the one that `getUserInterface` then names.
  Each load of a view runs its `onLoad` as a new strict function whose variables the view's other scripts
  share. `unload('_cm')` in a script opens the template that `getUserInterface` then returns.
  `app.ui` records what the view asks its display to show, without drawing it: `formats` (what each eval
  shows, in document order: an `outputFormat` script's result, or the input's value and its formatted
  text), `texts` and `styles` (from `setText` and `setStyle`, by target), `rotations` (from `gaugeControl`:
  degrees clockwise by target, `#gauge` or for an element in it `#gauge #hand`), `takeCommands()` (`navigate`,
  `next`, `previous`, ... since the last call), `canvases` (the drawing calls of each canvas build, with the
  drawing state) and `graphs` (per graph element: its last 30 samples, one per tick, the Y range and the grid
  labels; only `subscribe` graphs have samples, others say why in `unsupported`; `noMarks` says why a watch
  would draw only the grid), and `ranges` (per range element: the ends of its arc and the filled `fraction` of
  it, updated at each tick; `unsupported` says why there is none).
  `graphRange` and `gridLabels` compute the range and labels on their own.

### Memory

- `checkpoint(label)` and `memory()` give the figures the command prints. `app.log` has trace/systemEvent
  output, script errors and calls to functions that are approximated or not simulated.
- `memoryUse()` gives the bytes, blocks and strings held now, garbage included, and at the `peak` since the
  baseline, without running a GC. Each is a triple for `watchUse`.
- `breakdown(top?)` tells what the app holds now: bytes and allocated blocks by kind,
  function bytes by source, the largest items.
  With `breakdown: true` every checkpoint has one.
- `gcAfterScripts` (option, default true) runs a full GC after every script. With `false`, garbage waits for the
  engine's own GC and can raise peaks.
- `budgetVerdict(bytes, blocks, strings, budget = VERTICAL_BUDGET)` says whether an app that needs `bytes`
  in `blocks` allocated blocks, `strings` of them strings, above the baseline (lowmem) fits a watch's
  budget: `'fits'`, `'close'` or `'too big'`. `watchUse(bytes, blocks, strings, budget)` is what the
  budget compares: `bytes` plus `budget.stringBytes` per string and `budget.blockBytes` per other block,
  what the watch spends beyond what the sandbox counts. A checkpoint's `peak`, `peakBlocks` and
  `peakStrings` are such a triple. `VERTICAL_BUDGET` was measured on a Suunto Vertical
  with software 2.50.28.

### BLE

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

## Watch functions

Simulated: `$` (`get`, `put`, `subscribe`, `unsubscribe`), `setTimeout`/`setInterval` and their clear functions
on the simulated clock, `localStorage`, `evalFile`, `control(target, 'REFRESH')`, `trace`, `systemEvent`, and
`appConn` (`connect`, `regUuid`, `enaCharNotf`, `readChar`, `writeChar` with at most 20 bytes), answered after the
calling script, with disconnects (101, then the watch's own reconnect: 100) and failures (112, 108, 110, 103,
105). Notifications the app has not enabled are dropped; ones longer than 124 bytes (the watch's MTU 127 − 3)
are delivered and logged.
Of the variables of the watch's own scripts there are `batteryLevel`, the value of `/Device/Power/BatteryLevel`
(0 without one), and `powersave`, which is always `false`.
Approximated: `translate` returns its text (`'[viewMode]'`: the view mode); `formatValue` with a format it does
not know (no `formats` given, or one not in them) returns the plain value. Recorded in `app.ui` for a display:
`setText`, `setStyle`, `setVis` (as the style `visibility`), `gaugeControl`, `navigate`, `next`, `previous`,
`first`, `last`, `open`, `close`, `select`, and the canvas drawing calls. `transformation()`, for the style
`TRANSFORMCONTENT`, returns a new object each call; its methods but `apply` return the object, so they chain,
and it has no string value (`'' + transformation()` throws a `TypeError`, as does `apply()` without
arguments). `setStyle` records its `rotate(turns)` calls as a CSS transform, such as `rotate(0.5turn)`;
`translate`, `scale`, `skew` and `apply` are stubs, and `apply` returns `undefined`.
`getStyle('css:<selector>', property)` returns the value in the `css` option's rules for that exact selector
(`.c-green`), the later of two unless only the earlier is `!important`; `getStyle` on an element (`#id`) is a
stub. The other functions of the SuuntoPlus reference (`playIndication`, ...) are stubs that log the call.

## Engine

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

- `evaluate(source, { kind, strict })` compiles a `program`, a `functionBody` (returns the function) or an
  `expression`, as strict code if `strict` is true.
- Values cross the boundary as copies: primitives, arrays, plain objects, `Uint8Array`. Functions, and anything
  requested with `asRef: true`, come back as a `JsRef`; release it when done, it keeps the value alive.
- `call`, `get`, `set` work on references. `engine.global` is the global object.
- `defineFunction(target, name, fn)` installs a host function. Host functions can call back into the engine.
- `Engine.create` options: `variant`, `heapLimit`, `blockLimit` (largest single allocation; default
  `WATCH_BLOCK_LIMIT`, 4,096 bytes, for lowmem, none for default; 0 for none).
- `stats()` gives live bytes, peak, blocks, allocation counts, the largest request, the largest request for
  one of the engine's own blocks (a value stack or the string table), refused allocations, and attempts
  refused for the block limit with the largest of those requests (requested sizes, allocator overhead
  excluded). `resetPeak()`, `gc()`, `setHeapLimit()`, `setBlockLimit()`, `layout()`.
- `heapWalk()` lists every string, object and buffer with its bytes, a description and, for functions and
  code, the source it was compiled from (the `name` given to `evaluate`).

Variants: `lowmem` (default) is Duktape's low-memory configuration with 16-bit heap pointers and 4-byte
alignment, the closest known match to the watch (its buffer headers match the watch's to the byte). Its heap
is one 256 KB arena, which those pointers can address. `default` is Duktape's stock configuration, an upper
bound. Both are 32-bit builds with 8-byte values.
