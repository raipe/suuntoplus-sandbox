# Changelog

## Unreleased

- `app.ui.ranges`: how much of its arc each `<range>` element fills.
- `watchResources()`: sample values for what the watch knows with or without an exercise.
- `parseXml`: `content` has an element's text and child elements in document order.
- An `outputFormat` or `build` script may end with `;`.

## 0.1.0 (2026-12-27)

First release: runs built SuuntoPlus apps (`.fea`, `.dev`) in Duktape without a watch, from the command line or
TypeScript, and reports their memory, compared with what apps could hold on a Suunto Vertical. Device apps can use a
simulated peripheral, a real BLE device or a recorded session. Nothing is rendered.
