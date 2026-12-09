# bare-wasm-player

Standalone JavaScript wrapper for the Rust WebAssembly media engine. It runs in Holepunch Bare, Node.js, and browsers with bundled `lite` and `full` WASM binaries and zero external repository dependencies.

## Features

- **Cross-runtime adapters** via package conditional imports (`#runtime`, `#source-file`, `#source-http`) for Bare, Node.js, and browsers.
- **Pluggable random-access sources**: `MemorySource`, `FileSource`, `HyperblobSource`, and `HttpRangeSource`.
- **Two-tier WASM engine** bundled in `wasm/`: starts fast on `peartube_web_lite.wasm` and upgrades automatically to `peartube_web.wasm` when a container or software decoder requires it.
- **Async non-blocking cache**: handles `HOST_WOULD_BLOCK` / `STEP_NEED_BYTES` misses and deduplicated 2 MiB block fetches cleanly for async sources such as Hyperblobs and HTTP Range servers.
- **Multiple output modes**: MSE fMP4 segments (`mse`), WebCodecs packets (`webcodecs`), and decoded software video/audio/subtitle frames (`software`).

## Install

```bash
npm install bare-wasm-player
```

When you run inside Holepunch Bare, install the optional Bare modules that your source needs (`bare-fs`, `bare-hrtime`, `bare-url`, `bare-http1`, `bare-https`, and `hypercore-byte-stream` for Hyperblobs).

## Usage

### Memory buffer (Bare, Node.js, or Browser)

```js
import { MemorySource, createPlayer } from 'bare-wasm-player'

const source = new MemorySource(mediaBytes, { ext: 'mkv' })
const player = createPlayer(source)

try {
  const manifest = await player.open()
  console.log(manifest.container, manifest.duration, manifest.tracks)

  await player.configure({ mode: 'mse' })

  for await (const seg of player.stream()) {
    console.log(seg.kind, seg.pts, seg.data.byteLength)
  }
} finally {
  await player.destroy()
}
```

### Local file (Bare or Node.js)

```js
import { FileSource, createPlayer } from 'bare-wasm-player'

const source = new FileSource('./video.mkv')
const player = createPlayer(source, { ownSource: true })

try {
  await player.open()
  await player.configure({ mode: 'webcodecs' })
  await player.seek(12.5)

  const seg = await player.nextSegment()
  console.log(seg)
} finally {
  await player.destroy()
}
```

### Hyperblob (Bare or Node.js)

```js
import { HyperblobSource, createPlayer } from 'bare-wasm-player'

const source = new HyperblobSource(blobs, blobId, { ext: 'mkv' })
const player = createPlayer(source, { ownSource: true })

try {
  await player.open()
  await player.configure({ mode: 'mse' })

  for await (const seg of player.stream()) {
    // Handle mse-init, mse-segment, mse-audio-init, mse-audio-segment, or subtitles
  }
} finally {
  await player.destroy()
}
```

### HTTP Range URL (Bare, Node.js, or Browser)

```js
import { HttpRangeSource, createPlayer } from 'bare-wasm-player'

const source = new HttpRangeSource('https://example.com/media.mp4', { ext: 'mp4' })
const player = createPlayer(source, { ownSource: true })

try {
  await player.open()
  await player.configure({ mode: 'mse' })

  for await (const seg of player.stream()) {
    // Process segments as they arrive
  }
} finally {
  await player.destroy()
}
```

## API Overview

- `createPlayer(source, opts)` / `new WasmMediaPlayer(source, opts)`
  - `open(opts?)` -> probes the source and returns the media manifest.
  - `configure({ video, audio, subtitle, mode, audioMse, signal })` -> configures tracks and output mode (`'mse'`, `'webcodecs'`, or `'software'`).
  - `nextSegment(opts?)` -> returns the next decoded segment or `null` at EOF.
  - `stream(opts?)` -> async generator over all segments until EOF.
  - `seek(timeSec, opts?)` -> seeks to a timestamp in seconds and returns the landed PTS.
  - `selectSubtitle(streamIndex, currentTimeSec?)` -> switches subtitle tracks.
  - `selectAudio(streamIndex, opts?)` -> switches audio tracks and re-seeks.
  - `memoryStats()` -> reports WASM linear memory, cached blocks/bytes, read counts, and `wouldBlockRetries`.
  - `destroy()` -> aborts in-flight fetches, frees WASM buffers, and closes the source when `ownSource: true`.
- Sources
  - `MemorySource(bytes, opts?)`
  - `FileSource(filePath, opts?)`
  - `HyperblobSource(blobs, blobId, opts?)`
  - `HttpRangeSource(url, opts?)`
- Low-level ABI & exports
  - `WasmAbi`, `STEP`, `MODE`, `STREAM_BLOCK_BYTES`, `HOST_WOULD_BLOCK`, `STEP_NEED_BYTES`, `decodeSegment`
  - `compileModule`, `instantiateModule`, `utf8Encode`, `utf8Decode`, `nowMs`, `createAbortController`
  - Subpath exports: `bare-wasm-player/wasm/lite`, `bare-wasm-player/wasm/full`, `bare-wasm-player/player`, `bare-wasm-player/abi`, `bare-wasm-player/sources/*`.

## Development & Tests

```bash
npm install
npm test
npm run test:bare
```

## License

MIT
