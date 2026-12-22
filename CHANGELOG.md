# Changelog

## 0.1.0 (unreleased)

- **Engine**: Duktape 2.7.0 compiled to WebAssembly, in Duktape's low-memory configuration (the closest
  known match to the watch) and its stock configuration (an upper bound). Every byte the engine allocates
  is counted, with an optional heap limit. The low-memory configuration refuses single allocations over 4,096
  bytes and calls more than 96 deep, and sizes its value stack as the watch's Duktape 2.1.1 does. main.js runs
  as strict code, without `Date`, `JSON`, `RegExp` or regular expression literals, as on the watch.
- **Apps**: runs built apps (`.fea`, `.dev`) through their callbacks, with resources, inputs and outputs,
  events, timers on a simulated clock, `localStorage`, and the scripts of their templates, without rendering.
  Each view load's scripts share one strict function scope, as on the watch, and `unload('_cm')` switches
  views.
- **Memory reports**: memory and blocks held at checkpoints, figures per callback and script, growth per tick, and a
  breakdown of what an app holds. The highest peak, with what the watch spends per block, is compared
  with what apps could hold on a Suunto Vertical: fits, close to the limit, or too big.
- **BLE**: device apps run against a simulated peripheral, or a real device through Web Bluetooth, in real
  time. Sessions with a real device can be recorded and replayed.
- **Display state**: what a view asks its display to show (texts, styles, navigation, canvas drawing) is
  recorded, and values are formatted with named formats from a format spec.
- **Displays**: apps run for a watch display, which sets the canvas size. On UI1 displays there is no
  `localStorage`, as on the watch.
- **Command**: `suuntoplus-sandbox app.fea` runs a default scenario, start menu included (`evaluate` runs
  there before `onExerciseStart`, as on the watch), and prints the report.
- **TypeScript API**: `App` to load, drive and measure an app, and `Engine` for the engine underneath.
