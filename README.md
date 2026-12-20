# suuntoplus-sandbox

Runs built SuuntoPlus apps (`.fea`, or `.dev` for device apps) in Duktape, the watch's JavaScript engine,
compiled to WebAssembly, and measures their memory. Usable from TypeScript (tests, simulators) and as a command.

Use it to see how much memory an app needs and what takes it, to compare versions of an app, and to test an
app's logic without a watch.

**Unofficial.** Not affiliated with or endorsed by Suunto. SuuntoPlus is a trademark of Suunto.

Status: Apps run their callbacks, resources, timers, the scripts of their templates and BLE (`appConn`, with a
simulated peripheral, a real device, or a recorded session); nothing is rendered. The figures are close to the
watch's, and the report compares them with how much an app could hold on a watch: see
[How close to the watch](docs/accuracy.md). Plans are in [PLAN.md](PLAN.md).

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

Runs the app through its lifecycle with 60 seconds of evaluate, timers and subscriptions, and prints memory
at checkpoints, figures per callback and script, growth per tick (a leak indicator), outputs and the app's
log. Device apps talk to a simulated peripheral, or to a real BLE device whose session can be recorded and
replayed. `--help` lists all options; see [Command line](docs/command-line.md) for details.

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

## How close to the watch

The engine is Duktape, as on the watch; its low-memory configuration asks for the same sizes as the watch where
they were measured, and fails single allocations over 4,096 bytes as the watch does. How much heap an app gets
there and how its allocator fragments are not known, so treat the figures as a close estimate for comparing
versions of an app and finding what takes memory, and test on a watch before relying on an app. See
[How close to the watch](docs/accuracy.md), and how to [help calibrate](docs/accuracy.md#help-calibrate) with a
watch's out-of-memory log lines.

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
