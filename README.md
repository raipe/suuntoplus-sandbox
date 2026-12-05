# suuntoplus-sandbox

Runs built SuuntoPlus apps (`.fea`) in the watch's JavaScript engine, Duktape 2.7.0 compiled to WebAssembly,
and measures their memory. Usable from TypeScript (tests, simulators) and, later, as a command.

**Unofficial.** Not affiliated with or endorsed by Suunto. SuuntoPlus is a trademark of Suunto.

Status: early development. The engine layer works; running `.fea` apps is next. See [PLAN.md](PLAN.md).

## Engine API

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

- `evaluate(source, { kind })` compiles a `program`, a `functionBody` (returns the function) or an `expression`.
- Values cross the boundary as copies: primitives, arrays, plain objects, `Uint8Array`. Functions, and anything
  requested with `asRef: true`, come back as a `JsRef`; release it when done, it keeps the value alive.
- `call`, `get`, `set` work on references. `engine.global` is the global object.
- `defineFunction(target, name, fn)` installs a host function. Host functions can call back into the engine.
- `stats()` gives live bytes, peak, blocks, allocation counts, the largest request and refused allocations
  (requested sizes, allocator overhead excluded). `resetPeak()`, `gc()`, `setHeapLimit()`, `layout()`.

Variants: `lowmem` (default) is Duktape's low-memory configuration, the closest known match to the watch;
`default` is Duktape's stock configuration, an upper bound. Both are 32-bit builds with 8-byte values.

## Development

Requires Node 22+.

```
npm install
npm run typecheck
npm test
npm run build
```

The built WebAssembly (`wasm/`) is committed, so the above needs no C toolchain. To rebuild it after changing
`native/`:

```
git clone --depth 1 https://github.com/emscripten-core/emsdk.git .toolchain/emsdk
.toolchain/emsdk/emsdk install 7.0.3 && .toolchain/emsdk/emsdk activate 7.0.3
npm run fetch-duktape
npm run build-wasm
```

Versions are pinned in `scripts/versions.mjs`; CI rebuilds `wasm/` and fails if it differs from the committed files.

## License

MIT, see [LICENSE](LICENSE). The engine is Duktape (MIT, Copyright (c) 2013-present by Duktape authors).
