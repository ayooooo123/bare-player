# bare-player

`bare-player` is a cross-platform media demuxer, audio/subtitle decoder, and fMP4/WebM remuxer for Bare, BareKit, Node.js, and browsers. It is built for JavaScript and P2P app developers who want MKV, MPEG-TS, cinema audio (AC-3, DTS, TrueHD, FLAC), and subtitle playback without bundling FFmpeg or libVLC.

Under the hood, a memory-safe Rust engine ships as per-platform native `.bare` N-API prebuilds with automatic WebAssembly fallback and seamless `lite` to `full` tier upgrades.

## Install

```sh
npm i bare-player
```

Only your host platform's optional `.bare` addon plus the `lite` WebAssembly fallback are installed. For exotic containers (WAV, AVI, FLV, and 70+ formats) or software video decoding, also install the optional `full` WASM tier:

```sh
npm i bare-player-full
```

## Quick Start

```js
import { MemorySource, createPlayer } from 'bare-player'

const source = new MemorySource(mediaBytes, { ext: 'mkv' })
const player = createPlayer(source)

try {
  const manifest = await player.open()
  await player.configure({ mode: 'mse' })

  for await (const segment of player.stream()) {
    console.log(segment.kind, segment.pts, segment.data.byteLength)
  }
} finally {
  await player.destroy()
}
```

Output prints each emitted segment's kind (`mse-init`, `mse-segment`, `audio-planar-f32`, `sub-text`, etc.), presentation timestamp in seconds, and payload byte length.

### Local File

```js
import { FileSource, createPlayer } from 'bare-player'

const player = createPlayer(new FileSource('./video.mkv'), { ownSource: true })

try {
  await player.open()
  await player.configure({ mode: 'webcodecs' })
  await player.seek(12.5)

  const segment = await player.nextSegment()
  console.log(segment)
} finally {
  await player.destroy()
}
```

### Hyperblobs (Direct P2P, No HTTP Proxy)

```js
import Corestore from 'corestore'
import Hyperblobs from 'hyperblobs'
import { HyperblobSource, createPlayer } from 'bare-player'

const store = new Corestore('./storage')
const blobs = new Hyperblobs(store.get({ name: 'media' }))
const player = createPlayer(new HyperblobSource(blobs, blobId, { ext: 'mkv' }))
```

### HTTP Range URL

```js
import { HttpRangeSource, createPlayer } from 'bare-player'

const player = createPlayer(new HttpRangeSource('https://example.com/movie.mkv'), {
  ownSource: true
})
```

## Architecture & Packages

- **JS front end (`lib/`, `index.js`, `index.d.ts`):** Runtime-neutral `Player` controller, cache loader, and sources (`MemorySource`, `FileSource`, `HyperblobSource`, `HttpRangeSource`), resolved across `bare`, `browser`, and `node` via `package.json` `#imports`.
- **Native `.bare` prebuilds (`npm/<os>-<arch>`):** Optional single-platform N-API addons (~2.1 MB unpacked) for `android-arm64`, `darwin-arm64`, `ios-arm64`, `linux-x64`, and `win32-x64`.
- **WebAssembly tiers:** `bare-player` bundles the `lite` WASM fallback (`wasm/bare_player_lite.wasm`, 2.4 MB unpacked package); `bare-player-full` adds the `full` WASM engine (9.5 MB unpacked) loaded automatically on `STEP_NEEDS_FULL`.
- **Rust core (`native/`):** Pure-Rust `cdylib` (`bare-player-native`) with no C/C++ codec dependencies.

## Examples

**Browser MSE Player (zero build):**

```sh
node examples/browser/server.js
```

Open `http://127.0.0.1:4173/examples/browser/` to drag and drop MKV/MP4/TS/WAV files or test the built-in MKV (`lite`) and WAV (auto `full`) samples.

**Bare P2P Hyperblobs Streaming:**

```sh
bare examples/bare-p2p/index.js [path/to/video.mkv]
```

Stores a file (or generated sample MKV) in `corestore` + `hyperblobs`, streams fMP4 segments through `HyperblobSource`, seeks, and prints cache statistics. Runs in both Bare and Node.js.

## Performance Snapshot

On Apple M1 Pro (`darwin-arm64`, single-threaded, in-process), `bare-player`'s 2.0 MiB native `.bare` addon remuxes H.264 + decodes 48 kHz stereo FLAC at **1,222–1,331 MiB/s (7,804x–8,500x real-time)** on synthetic MKV workloads (3.7x–5.0x faster than single-threaded `ffmpeg 9.0.2` CLI) and sustains **~500x real-time (420 MiB/s)** on a 422 MiB 10-minute 720p H.264 + FLAC L5 file.

Run the benchmark locally:

```sh
npm run bench
node bench.js --duration 600 --compare-ffmpeg
node bench.js --file /path/to/video.mkv --compare-ffmpeg
```

## Documentation

- [`docs/api.md`](docs/api.md) — Full `Player` / `createPlayer` options, methods, track switching, and `memoryStats()`.
- [`docs/prebuilds-and-benchmarks.md`](docs/prebuilds-and-benchmarks.md) — Package sizes, building native prebuilds (`./native/build.sh`), engine comparison table, and full benchmark & latency tables.

## Contributing

Install dependencies with `npm ci --force` (needed for optional platform packages) and verify formatting, lint, and tests across Bare and Node.js:

```sh
npm run lint
npm test
```

## License

MIT
