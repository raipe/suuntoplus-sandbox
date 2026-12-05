# suuntoplus-sandbox

Runs built SuuntoPlus apps (`.fea`) in the watch's JavaScript engine, Duktape 2.7.0 compiled to WebAssembly,
and measures their memory. Usable from TypeScript (tests, simulators) and as a command.

**Unofficial.** Not affiliated with or endorsed by Suunto. SuuntoPlus is a trademark of Suunto.

Status: early development. See [PLAN.md](PLAN.md) for the design and milestones, and [prototype/](prototype/)
for the WebAssembly feasibility test.

## Development

Requires Node 18+.

```
npm install
npm run build
```

Building the WebAssembly engine needs Emscripten and the Duktape source; see [prototype/README.md](prototype/README.md).
Users of the package will not need either: the `.wasm` ships in the package.

## License

MIT, see [LICENSE](LICENSE). The engine is Duktape (MIT, Copyright (c) 2013-present by Duktape authors).
