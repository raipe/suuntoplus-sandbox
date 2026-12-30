# Changelog

## Unreleased

- Watch face support: view modes, taps, and sample values for what the watch knows without an exercise.
- More details of what views show: how full `<range>` elements are, and the order of text and child elements.
- Templates can hide and turn elements with `setVis`, `gaugeControl` and `transformation()`.
- `onTap` scripts now count towards an app's memory, so some figures are higher than before.
- `app.usedResources()` tells which resources an app has read.

## 0.1.0 (2026-12-27)

First release: runs built SuuntoPlus apps (`.fea`, `.dev`) in Duktape without a watch, from the command line or
TypeScript, and reports their memory, compared with what apps could hold on a Suunto Vertical. Device apps can use a
simulated peripheral, a real BLE device or a recorded session. Nothing is rendered.
