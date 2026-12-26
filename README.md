# suuntoplus-sandbox

Runs built SuuntoPlus apps (`.fea`, or `.dev` for device apps) in Duktape, the watch's JavaScript engine,
compiled to WebAssembly, and measures their memory. Usable from TypeScript (tests, simulators) and as a command.

Use it to see how much memory an app needs and what takes it, to compare versions of an app, and to test an
app's logic without a watch.

**Unofficial.** Not affiliated with or endorsed by Suunto. SuuntoPlus is a trademark of Suunto.

## Limitations

- **Nothing is rendered.** Template scripts run, but no screen is drawn.
- **Whether an app fits is judged against one watch**, a Suunto Vertical with software 2.50.28, whatever `--display`
  is. Other watches have not been measured: you can [help calibrate](calibration/README.md) with yours.
- **Memory figures are estimates.** The sandbox runs Duktape 2.7.0 and the watch 2.1.1, and the watch's own memory use
  varies. Use the figures to compare versions of an app and to find what takes memory.
- **Some watch functions are approximated or only logged.** The report lists the ones an app called.

Test on a watch before relying on an app. [How close to the watch](docs/accuracy.md) has the details.

## Install

You need an app built with the [SuuntoPlus Editor](https://apizone.suunto.com/suuntoplusEditor), and Node 22 or later.
Not on npm yet: install the package attached to a
[GitHub release](https://github.com/raipe/suuntoplus-sandbox/releases),

```
npm install https://github.com/raipe/suuntoplus-sandbox/releases/download/v0.1.0/suuntoplus-sandbox-0.1.0.tgz
```

or build it from source (see [Development](#development)).

## Command line

```
npx suuntoplus-sandbox app.fea --ticks 60 --resource Activity/Move/-1/HeartRate/Current=140
```

Runs the app through its lifecycle with 60 seconds of evaluate, timers and subscriptions, and prints memory
at checkpoints, figures per callback and script, growth per tick (a leak indicator), outputs and the app's
log. Device apps talk to a simulated peripheral, or to a real BLE device whose session can be recorded and
replayed. `--help` lists all options; see [Command line](docs/command-line.md) for details.

Part of a report:

```
Growth: +8.0 B per tick (live after GC, ticks 5-10)  <- possible leak
Block limit 4,096 B: not exceeded

Suunto Vertical: fits
  watch use 7,247 B: peak 3,608 B in 54 blocks, 23 of them strings; the watch spends 76 B more per string, 61 B per other block
```

## Library

```ts
import { App } from 'suuntoplus-sandbox';

const app = await App.load('app.fea', { resources: { '/Activity/Current/Speed': 3.2 } });
app.call('onLoad');
for (let t = 0; t < 60; t++) app.tick();
console.log(app.outputs(), app.memory());
app.dispose();
```

[API](docs/api.md) describes `App`, the simulated watch functions and `Engine`, the engine underneath.

## Help calibrate

Reports of how an app behaved on a watch, and measurements from watches other than the Vertical, make the figures
better. See [Help calibrate](calibration/README.md).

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

MIT, see [LICENSE](LICENSE). The engine is Duktape (MIT, Copyright (c) 2013-present by Duktape authors); its
license, authors and third-party notices ship in [wasm/duktape/](wasm/duktape/).
