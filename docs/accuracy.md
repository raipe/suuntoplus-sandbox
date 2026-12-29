# How close to the watch

Suunto does not document the watch's JavaScript engine or its memory, and apps cannot read the memory figures
on the watch, so the sandbox is built from what can be observed. Treat the figures as a close estimate for
comparing versions of an app and finding what takes memory, and test on a watch before relying on an app.

## Memory

- **Measured here, not on the watch**: bytes the app holds, peaks, the largest block. These are Duktape's
  requested sizes, without what the watch spends per block (below).
- **How much an app can hold, checked on a Suunto Vertical** (software 2.50.28): a test app that holds a
  fixed amount from load to the end held what the sandbox counts as 69,892 bytes above the baseline in 4,096
  byte blocks through whole exercises, and the watch unloaded it at 72,452. In 64 byte blocks it held 36,392
  and ran out at 39,702; in 1,024 byte blocks it held 69,050 for 22 minutes; 340 small objects (31,749)
  held and 400 were unloaded. The watch spends about 76 bytes per string and 61 per other block more than
  the sandbox counts: with those, the most that held comes to 79,991. What fails varies: one
  run ran out of memory at 74,923, and the same amount held minutes later, after a restart. The watch's
  JavaScript heap is 133,120 bytes, shared with the firmware's own scripts and other apps. When the
  firmware runs short, it unloads the app, without telling the user: the app can be selected in the start
  menu but is not there in the exercise, or shows a black screen there if the exercise had started. The
  report compares an app's highest peak, plus those costs for the strings and blocks allocated then, with
  this budget. Only strings, Uint8Arrays and objects of three properties, and this watch, have been
  measured.
- **Not known**: whether the firmware runs a GC between callbacks (the sandbox does, which gives the lower
  bound of peaks; `--no-gc-after-callbacks` leaves it to the engine), and how the watch's allocator
  fragments: it needs contiguous free space, so a large block can fail while enough memory is free in total
  (on the Vertical, 9 KB was free after the last 4,096-byte block that fit).

## Engine and app behaviour

- **Engine**: Duktape, which the watch's logs name. The watch runs 2.1.1, with its built-in objects in ROM; the
  sandbox runs 2.7.0. `lowmem` is Duktape's low-memory configuration with 16-bit fields and pointers. Its
  requests match the watch's to the byte where they were measured: the watch logs the size of an allocation
  that fails, and a typed array, a growing array, string and object, and a function being compiled ask for
  the same sizes on both. Other structures are assumed to match too.
- **Block limit, checked on a watch**: the watch refuses any single allocation over 4,096 bytes, however much
  memory is free, and `lowmem` does the same. So an array grown past about 500 elements, a string over 4,083
  characters, an object with more than 309 properties, or a function of more than about 250 short statements
  fails, and so does a value stack that grows past it (`Array.prototype.join` of a long array).
- **Call depth, checked on a watch**: at most 96 calls can be on the call stack, the callback included, and
  `lowmem` allows the same. There the call that goes too deep throws a `RangeError`; on the watch, an `Error`.
- **Language, checked on a watch**: main.js and template scripts are strict code, and there is no `Date`,
  `JSON` or `RegExp`. The sandbox does the same.
- **Views, checked on a watch**: each time a view loads, its `onLoad` runs as a new function, and the view's
  other scripts see its variables; main.js and other views do not. `unload('_cm')` opens the template
  `getUserInterface` then returns, without the old view's `onDeactivate`. The sandbox does the same, but
  opens the new view at once (the watch, about a second later), and `this` in `onActivate` is `undefined`
  (on the watch, a number).
- **View modes, not checked on a watch**: a change of the mode runs the old view's `onDeactivate`, then opens
  the new view, which starts anew. A view in low power is updated every second, as any other.
- **Not simulated**: rendering (template scripts run, elements are not drawn; graphs and ranges get
  their data), ranges with a script as input, graphs
  with `get value` or `get compilation` input, or with a script or several sources as input, more than one BLE
  connection, the accelerometer, `translate` (except `'[viewMode]'`), and the `auto` and `timediff` formats. In named formats, the `!`
  pattern specifier has no effect and a value beyond the last range uses the last range; whether the watch
  does the same is not known. With a real BLE device, the computer's Bluetooth stack stands in for the
  watch's: MTU, timing and how a device is chosen differ. Disconnects of a real device can go unnoticed: see
  [BLE devices](command-line.md#ble-devices). When the user disables an app in the start menu, the watch calls
  its `onExerciseEnd` with no exercise started; the sandbox has no scenario for that.

## BLE

- **Assumed**: a connect keeps searching until a device is found; two search parameters must both
  match; registrations and enabled notifications survive a reconnect; failed reconnect attempts are not shown
  to the app.

## Graphs

- **Checked on a watch**: a `subscribe` graph takes one sample per second, also while its input stays
  the same; `autoscale` follows the data, not the suggested `min`/`max`; `flexible` is the suggestion
  widened to the data; `fixed` is the suggestion, and a line leaves out values beyond it; bars start from
  the bottom of the graph and stop at a fixed maximum. For a value below a fixed minimum the watch draws a
  slanted line that changes angle over time, which looks like a firmware bug. `separate bars` are drawn, in
  the stroke colour, only when the graph has both a fill and a stroke colour (checked with fixed ranges
  only); otherwise only the grid shows. A line's fill and its dots use the fill and stroke colours. Grid
  lines are grey whatever the graph's `color`, which colours only the grid labels. Ends that are not fixed
  are rounded outward to whole numbers (data from 0.01 to 0.02 gets the range 0 to 1), and grid labels in
  the `auto` format have three decimals. A small `slack` (0.1) changes nothing; a larger one (0.3, 1) moves
  the outer grid lines' labels inward while the line keeps its scale, so the line crosses them. The sandbox
  ignores `slack`.
- **Assumed**: the sample is taken at the end of the tick; graphs on uiViewSet pages that are not
  shown sample too; `REFRESH` does not change a subscribe graph. Y range: the suggested `min`/`max` give the
  range only when there are no samples; `flexible` ends are rounded like `autoscale` ones; data that does
  not reach a fixed end moves the other end onto it. A grid label without a known value format has at most
  three significant digits.

## Ranges

- **Assumed**: a range fills its arc by the share of its input in `ubound`, from `arcStart`; an input above the
  bound fills all of it. The ends of the arc are in turns, clockwise from 3 o'clock.

## Help calibrate

See [Help calibrate](../calibration/README.md) for how to report what an app did on a watch, or measure another
watch.
