# Changelog

## Unreleased

- `app.ui.ranges`: how much of its arc each `<range>` element fills.
- `watchResources()`: sample values for what the watch knows with or without an exercise.
- `app.usedResources()`: the resources the app has read so far.
- `parseXml`: `content` has an element's text and child elements in document order.
- `app.tap(index)` runs the `onTap` scripts of a view. They are compiled with its other scripts, so the memory
  figures of apps that have them are higher than before.
- `viewMode` option and `app.setViewMode(mode)`: the full, low power and preview views of watch faces.
- The variables `batteryLevel` and `powersave` of the watch's own scripts, which Suunto's battery component uses.
- An `outputFormat` or `build` script may end with `;`.

## 0.1.0 (2026-12-27)

First release: runs built SuuntoPlus apps (`.fea`, `.dev`) in Duktape without a watch, from the command line or
TypeScript, and reports their memory, compared with what apps could hold on a Suunto Vertical. Device apps can use a
simulated peripheral, a real BLE device or a recorded session. Nothing is rendered.
