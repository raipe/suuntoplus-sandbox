# Command line

```
npx suuntoplus-sandbox app.fea --ticks 60 --resource Activity/Move/-1/HeartRate/Current=140
```

Runs the app (a `.fea`, or `.dev` for device apps, as built by the SuuntoPlus Editor) through onLoad,
10 seconds in the start menu (evaluate, timers and subscriptions, as the watch runs them there;
`--menu-ticks`), onExerciseStart, getUserInterface, the scripts of the template it names (without
rendering), 60 seconds of evaluate, timers and subscriptions (`--ticks`), onExerciseEnd and
getSummaryOutputs, and prints:

- memory at checkpoints: bytes and blocks held after GC, the peak since the previous checkpoint, the largest
  single block and the largest engine block (a value stack or the string table, which grow with what the
  engine does, such as deep calls or `Array.prototype.join`)
- per callback and script (template scripts, timers, subscriptions): calls, errors, peak, largest block,
  largest engine block, allocations
- growth per tick over the second half of the run (a leak indicator)
- the highest watch use against what apps could hold on a Suunto Vertical (software 2.50.28): fits, close
  to the limit, or too big (the watch then unloads the app, without telling the user). Watch use is a
  checkpoint's peak plus what the watch spends per string and per other block allocated then, beyond what
  the sandbox counts.
  Not shown with `--memory-limit` or `--variant default`. The peak includes garbage a GC could free; for
  an app close to the limit or over it, the report gives a `--memory-limit` that shows whether it runs in
  what an app held there
- outputs, trace/systemEvent output, resources the app read that had no value, and the watch functions the
  app called that are approximated or not simulated yet

All figures are above the baseline (the engine and the watch's native functions). `--memory-limit <bytes>` runs
with a heap budget; single allocations over 4,096 bytes fail, as on the watch, and are reported (`--block-limit
<bytes>` changes the limit, 0 removes it); `--json <file>` writes everything as JSON. `--help` lists all options.

Resources have no value unless given. `--resource <path=value>` sets one; `--exercise-resources` sets common
ones to a steady run (heart rate, speed, distance, duration, altitude, activity, location), and `--resource`
values replace those.

`--display <id>` runs the app for a watch display (default `q`; the Vertical is `o`). Give the one the package was
built for: the package does not tell. The IDs are under "Watch displays" in the SuuntoPlus reference
(`SuuntoPlus: Open Documentation` in the SuuntoPlus Editor). The display does not change the memory verdict, which is
always for the Vertical. On the UI1 displays `s`, `m` and `l` there is no `localStorage`, as on the watch.

## BLE devices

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
- With webbluetooth 7.1.1, a real device that disconnects on its own (out of range, battery out) is not
  reported: notifications stop, but the app never gets 101, and does not reconnect. Disconnects in a
  replayed recording and from the simulated peripheral are reported.

## Memory breakdown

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
function in the minified source).

## Garbage collection

A full GC runs after every callback, so that peaks show what the app needs. Whether the watch does the same is
not known. `--no-gc-after-callbacks` leaves garbage to the engine's own GC; running with and without it gives the
range for peaks.
