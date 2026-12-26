# API Reference

## `createPlayer(source[, options])` / `new Player(source[, options])`

Create a player backed by `source` (`MemorySource`, `FileSource`, `HyperblobSource`, `HttpRangeSource`, or any object implementing `size()` and `read()`).

Options include:

- `backend`: `'auto'` (default), `'native'`, or `'wasm'`.
- `tier`: `'lite'` (default) or `'full'`.
- `autoUpgrade`: automatically upgrade from `lite` to `full` on `STEP_NEEDS_FULL` (default `true`).
- `ext`: container extension hint (e.g. `'mkv'`, `'mp4'`).
- `ownSource`: close `source` in `player.destroy()` (default `false`).
- `nativePath`: explicit path or file URL to a `.bare` addon.
- `wasmPath` / `wasmUrl` / `wasmBytes` / `wasmModule`: explicit WASM override.

Full TypeScript declarations live in [`index.d.ts`](../index.d.ts).

## Methods

### `const manifest = await player.open([options])`

Probe the source and return the parsed media manifest (`container`, `duration`, `mseType`, `tracks`).

### `const config = await player.configure([options])`

Select streams (`video`, `audio`, `subtitle`), output `mode` (`'mse'`, `'webcodecs'`, or `'software'`), and optional `audioMse`.

For software video decoding, build the `full` tier and select `mode: 'software'`. The native player decodes video with the Rust codecs and copies visible YUV rows directly into the JavaScript output buffer.

### `const segment = await player.nextSegment([options])`

Decode or remux the next segment, or return `null` at EOF.

### `for await (const segment of player.stream([options]))`

Async iterator over all segments until EOF.

### `const pts = await player.seek(timeSec[, options])`

Seek to `timeSec` (seconds) and return the landed presentation timestamp. For a precise seek in software mode, use `await player.seek(timeSec, { snapKeyframe: false })`.

### `player.selectSubtitle(streamIndex[, currentTimeSec])`

Switch the active subtitle track (`-1` or `null` to disable).

### `await player.selectAudio(streamIndex[, options])`

Switch the active audio track and seek to resume cleanly.

### `player.setMediaBps(bps)` / `player.setNetBps(bps)`

Update bitrate hints for adaptive buffering.

### `const stats = player.memoryStats()`

Return active `backend`, `tier`, `wasmLinearBytes`, `cachedBlocks`, `cachedBytes`, `bytesRead`, `syncReads`, `asyncReads`, and `wouldBlockRetries`.

### `await player.destroy()`

Abort in-flight fetches, release engine memory, and close the source when `ownSource` is `true`.
