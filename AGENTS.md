# AGENTS.md — bare-player

Thin router for `bare-player` (multi-runtime JS front end + pure-Rust `.bare` N-API addon and WASM engine).

## Commands

```sh
npm ci --force                                     # needed for optional per-platform packages
npm run lint                                       # prettier --check . && lunte
npm run format                                     # prettier --write . && lunte --fix
npm test                                           # brittle-bare test.js && brittle-node test.js (needs bare-runtime)
npm run bench                                      # bare + node benchmarks
./native/build.sh <target> [lite|full]             # darwin-arm64 | ios-arm64 | linux-x64 | android-arm64 | win32-x64
```

## Traps & Invariants

- **Runtime `#imports`:** `package.json` splits `#runtime`, `#source-file`, `#source-http`, `#fs`, `#http`, `#os`, `#path` across `bare`, `browser`, and `node`. Keep shared `lib/` modules runtime-agnostic.
- **Bare WASM & addon loading (`lib/runtime-bare.js`):**
  - Bare's V8 background WASM compile/instantiate threads do not ref the libuv loop; keep `withLoopRef()` around them or short scripts exit mid-compile.
  - Falls back to `bare-wasm` when `globalThis.WebAssembly` is missing.
  - Loads native addons via `import.meta.addon` / `Bare.Addon` in Bare and `process.dlopen` in Node.js (`lib/runtime-node.js`).
- **Native `.bare` builds (`native/build.sh`):**
  - Requires `RUSTC_BOOTSTRAP=1` + `-Z build-std=std,panic_abort` (auto-picks `nightly` if sysroot lacks `rust-src`).
  - `lite` uses `--profile release-lite --features lite` → `bare-player.bare`; `full` uses `--profile release --features full` → `bare-player-full.bare`.
  - Exports are filtered via `native/exports.darwin` / `native/exports.map`; Android sets `-z,max-page-size=16384` and requires `ANDROID_NDK_HOME`.
  - `build.sh` fails if `$HOME` leaks into `strings` output (remapped via `--remap-path-prefix`).
- **Pinned deps & lints:** Keep exact git rev pins in `native/Cargo.toml` (`# BEGIN pin-oxideav`). Clippy denies `todo`, `dbg_macro`, `await_holding_lock`.

## Pointers

- [`docs/api.md`](docs/api.md) · [`docs/prebuilds-and-benchmarks.md`](docs/prebuilds-and-benchmarks.md) · [`index.d.ts`](index.d.ts)
