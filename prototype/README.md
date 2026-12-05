# Prototype: Duktape in WebAssembly

Duktape 2.7.0 compiled to wasm32 with Emscripten and run from Node. It checks that the engine
builds and runs on Windows without a native toolchain, and that wasm32 gives watch-like memory numbers.

## Rebuild

```
git clone --depth 1 https://github.com/emscripten-core/emsdk.git .toolchain/emsdk
.toolchain/emsdk/emsdk install latest && .toolchain/emsdk/emsdk activate latest
curl -sSL -o vendor/duktape-2.7.0.tar.xz https://github.com/svaarala/duktape/releases/download/v2.7.0/duktape-2.7.0.tar.xz
tar -xf vendor/duktape-2.7.0.tar.xz -C vendor
node prototype/build.mjs [--native]      # --native also builds 64-bit binaries with gcc, for comparison
node prototype/run.mjs [script.js ...]
```

## Files

- `native/spjs.c`: Duktape (included as source) behind a counting allocator; exports for the host, plus `print` and `Mem.*` for scripts.
- `native/config/lowmem.h`: overrides from Duktape's `config/examples/low_memory.yaml`, spliced into `duk_config.h`.
- `build.mjs`: writes each variant's config and runs emcc.
- `run.mjs`: runs scripts in each variant and prints the layout, memory per step, a 32 KB budget test and timings.
- `samples/`: engine sanity checks and small memory probes.
