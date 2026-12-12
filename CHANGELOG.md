# Changelog

## Unreleased

- **Outputs start without a value**, as on the watch, instead of 0: `$.get` and `$.subscribe` handlers of an
  output are not called before the app sets it. Inputs still start at 0.
- **Simulated peripheral state**: `SimulatedPeripheral.connected`, and `characteristics()` lists what the
  app registered: UUIDs, whether notifications are enabled, and the last value.
- **Local time**: `/Dev/Time/LocalTime` and `/Dev/Time/LocalTime/Min` (changes once a minute), with the
  time zone from the `utcOffset` option (default UTC).
- **Real BLE devices**: `--ble-device <name|id|any>` runs a device app against a real device through Web
  Bluetooth (the optional webbluetooth package in Node), in real time. `--record <file>` saves the session
  as a trace, and `--ble-replay <file>` plays it back on the simulated clock, for repeatable runs on real
  data. `--ble-service` declares services the app registers.
- **BLE**: disconnects with the watch's reconnect, and failures (112, 108, 110, 103, 105), in `appConn` and the
  simulated peripheral (`disconnect`, `comeBack`, `failNext`). `appConn` sits on a `Peripheral` interface:
  `SimulatedPeripheral`, `WebBluetoothPeripheral`, `RecordingPeripheral`, `ReplayPeripheral`.
- **Real time**: `runRealtime`, `runDefaultScenarioRealtime`, `App.advance` and `App.nextTimerDue`.
  `tick()` now advances to the next whole second (the same as before unless `advance` was used).
- The fixture build keeps `.dev` for device apps.
- **Display state**: `app.ui` records what the view asks its display to show: `outputFormat` script
  results, `setText`/`setStyle`, navigation calls and canvas drawing calls. These natives now log as `ui`
  instead of `unimplemented`, and the command lists them as display calls.
- **Value formats**: named formats (`Count_Threedigits`, `Speed_Threedigits`, `Duration_Training`, ...) for
  evals and `formatValue`, from a format spec the `formats` option takes (none is included), in metric or
  imperial (`unitSystem`). Also `keyValue`, and `time` (a time of day, such as `time HH:mm`) and `duration`
  token formats.
  `app.ui.formats` now covers every eval, not only `outputFormat` scripts.

## 0.1.0 (2026-12-06)

First release.

- **Engine**: Duktape 2.7.0 compiled to WebAssembly in two builds. `lowmem` is Duktape's low-memory
  configuration with 16-bit fields and pointers and 4-byte alignment, the closest known match to the watch.
  `default` is Duktape's stock configuration, an upper bound. Every byte the engine allocates is counted:
  live bytes, peaks, the largest block, refused allocations, an optional heap limit.
- **Apps**: loads built packages (`.fea`, `.dev`) and runs their callbacks through the minified dispatcher,
  with manifest inputs and outputs, `localStorage` over `data.jsn`, `evalFile`, resources (values or
  functions of simulated time) for inputs, `$.get`, `$.put` and `$.subscribe`, events, timers on a simulated
  clock, and the scripts of the templates (view onLoad/onActivate/onDeactivate, canvas builds,
  `outputFormat` scripts, button handlers) without rendering.
- **BLE**: `appConn` and `enabledZappId`, with one simulated peripheral that is always in range and answers
  every request after the calling script. `App.ble.notify(charId, bytes)` sends notifications, `App.ble.writes`
  lists the app's writes. Handlers are counted under "BLE event".
- **Memory**: checkpoints, figures per callback and script, growth per tick, and a breakdown of what an app
  holds (by kind, by the source its functions came from, the largest items) from a walk of the heap.
- **Command**: `suuntoplus-sandbox app.fea` runs a default scenario and prints the report; `--breakdown`,
  `--gc-after-callbacks`, `--resource`, `--input`, `--storage`, `--memory-limit`, `--json`.
