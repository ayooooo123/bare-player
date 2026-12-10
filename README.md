# bare-player

Cross-platform media player engine for Bare, BareKit, Node.js, and browsers. Uses a prebuilt native `.bare` N-API addon where available with automatic WebAssembly fallback and `lite` to `full` tier upgrades.

```
npm i bare-player
```

## Usage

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

### Local file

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

### Hyperblobs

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

## API

### `const player = createPlayer(source[, options])` / `new Player(source[, options])`

Create a player backed by `source` (`MemorySource`, `FileSource`, `HyperblobSource`, `HttpRangeSource`, or any object implementing `size()` and `read()`).

Options include:

- `backend`: `'auto'` (default), `'native'`, or `'wasm'`.
- `tier`: `'lite'` (default) or `'full'`.
- `autoUpgrade`: automatically upgrade from `lite` to `full` on `STEP_NEEDS_FULL` (default `true`).
- `ext`: container extension hint (e.g. `'mkv'`, `'mp4'`).
- `ownSource`: close `source` in `player.destroy()` (default `false`).
- `nativePath`: explicit path or file URL to a `.bare` addon.
- `wasmPath` / `wasmUrl` / `wasmBytes` / `wasmModule`: explicit WASM override.

#### `const manifest = await player.open([options])`

Probe the source and return the parsed media manifest (`container`, `duration`, `mseType`, `tracks`).

#### `const config = await player.configure([options])`

Select streams (`video`, `audio`, `subtitle`), output `mode` (`'mse'`, `'webcodecs'`, or `'software'`), and optional `audioMse`.

#### `const segment = await player.nextSegment([options])`

Decode or remux the next segment, or return `null` at EOF.

#### `for await (const segment of player.stream([options]))`

Async iterator over all segments until EOF.

#### `const pts = await player.seek(timeSec[, options])`

Seek to `timeSec` (seconds) and return the landed presentation timestamp.

#### `player.selectSubtitle(streamIndex[, currentTimeSec])`

Switch the active subtitle track (`-1` or `null` to disable).

#### `await player.selectAudio(streamIndex[, options])`

Switch the active audio track and seek to resume cleanly.

#### `player.setMediaBps(bps)` / `player.setNetBps(bps)`

Update bitrate hints for adaptive buffering.

#### `const stats = player.memoryStats()`

Return active `backend`, `tier`, `wasmLinearBytes`, `cachedBlocks`, `cachedBytes`, `bytesRead`, `syncReads`, `asyncReads`, and `wouldBlockRetries`.

#### `await player.destroy()`

Abort in-flight fetches, release engine memory, and close the source when `ownSource` is `true`.

## Prebuilds & Full Tier

Native `.bare` prebuilds ship as per-platform optional packages so `npm i bare-player` only installs your target platform plus the `lite` WASM fallback:

- `bare-player-android-arm64`
- `bare-player-darwin-arm64`
- `bare-player-ios-arm64`
- `bare-player-linux-x64`
- `bare-player-win32-x64`

For exotic containers (WAV, AVI, FLV, etc.) or software video decoding, install the optional `full` WebAssembly tier:

```
npm i bare-player-full
```

To rebuild a prebuild from `native/` (pure-Rust crates pinned in `native/Cargo.toml` and `native/Cargo.lock`):

```
./native/build.sh <android-arm64|darwin-arm64|ios-arm64|linux-x64|win32-x64>
```

| Package                              |  Packed | Unpacked | Contents                                            |
| ------------------------------------ | ------: | -------: | --------------------------------------------------- |
| `bare-player`                        |  1.1 MB |   2.4 MB | JS API, sources, types, `lite` WASM fallback        |
| `bare-player-<os>-<arch>` (optional) | ~1.4 MB |  ~2.1 MB | Single-platform native `.bare` N-API addon          |
| `bare-player-full` (optional)        |  4.1 MB |   9.5 MB | Full WASM engine (all containers + SW video decode) |

## Examples

### Browser MSE Player (zero build)

```
node examples/browser/server.js
```

Open `http://127.0.0.1:4173/examples/browser/` to drag and drop local MKV/MP4/TS/WAV files or play the built-in MKV (`lite`) and WAV (auto `full`) samples.

### Bare P2P Hyperblobs Streaming

```
bare examples/bare-p2p/index.js [path/to/video.mkv]
```

Stores a media file (or generated sample MKV) in `corestore` + `hyperblobs`, streams fMP4 segments through `HyperblobSource`, seeks, and prints cache statistics. Runs in both Bare and Node.js.

## Benchmarks

Reproduce locally on the built-in 180 s MKV workload (H.264 + 48 kHz stereo FLAC + SRT, 28.18 MiB output, alternating `A/B/B/A`, `n=10` per backend, byte-identical 64-bit FNV-1a parity check `788a3111f8c23fa3`):

```
npm run bench
node bench.js --file /path/to/video.mkv
```

### Bare v1.38.0 (Native `.bare` vs WASM `lite`, median of `n=10`)

| Platform / CPU                          | Operation                            |        Native `.bare` |           WASM `lite` | Native speedup |
| --------------------------------------- | ------------------------------------ | --------------------: | --------------------: | -------------: |
| `darwin-arm64` (Apple M1 Pro, load 6.2) | Cold open + probe (`noCache`)        |               1.03 ms |               3.52 ms |      **3.40x** |
| `darwin-arm64` (Apple M1 Pro, load 6.2) | Full remux + FLAC decode (180 s)     |  29.62 ms (951 MiB/s) |  34.89 ms (808 MiB/s) |      **1.18x** |
| `darwin-arm64` (Apple M1 Pro, load 6.2) | Random seek + 1st segment (20 seeks) |         0.227 ms/seek |         0.261 ms/seek |      **1.15x** |
| `linux-x64` (Intel i7-10710U, load 3.0) | Cold open + probe (`noCache`)        |               2.33 ms |               8.84 ms |      **3.79x** |
| `linux-x64` (Intel i7-10710U, load 3.0) | Full remux + FLAC decode (180 s)     | 101.80 ms (277 MiB/s) | 170.40 ms (165 MiB/s) |      **1.67x** |
| `linux-x64` (Intel i7-10710U, load 3.0) | Random seek + 1st segment (20 seeks) |         0.439 ms/seek |         0.797 ms/seek |      **1.82x** |
| Both platforms                          | WASM linear heap                     |             **0 MiB** |              2.38 MiB |              - |

### Node.js 24.18.0 (Native `.bare` vs WASM `lite`, median of `n=10`)

| Platform / CPU                          | Operation                        |        Native `.bare` |          WASM `lite` | Native speedup |
| --------------------------------------- | -------------------------------- | --------------------: | -------------------: | -------------: |
| `darwin-arm64` (Apple M1 Pro, load 6.2) | Cold open + probe (`noCache`)    |               0.48 ms |              4.47 ms |      **9.32x** |
| `darwin-arm64` (Apple M1 Pro, load 6.2) | Warm open + probe                |               0.18 ms |              0.68 ms |      **3.85x** |
| `darwin-arm64` (Apple M1 Pro, load 6.2) | Full remux + FLAC decode (180 s) |  28.93 ms (974 MiB/s) | 32.28 ms (873 MiB/s) |      **1.12x** |
| `linux-x64` (Intel i7-10710U, load 3.0) | Cold open + probe (`noCache`)    |               1.44 ms |             27.75 ms |     **19.22x** |
| `linux-x64` (Intel i7-10710U, load 3.0) | Warm open + probe                |               1.06 ms |              5.50 ms |      **5.17x** |
| `linux-x64` (Intel i7-10710U, load 3.0) | Full remux + FLAC decode (180 s) | 121.13 ms (233 MiB/s) | 98.47 ms (286 MiB/s) |        0.81x\* |

\*On Node.js `linux-x64`, size-optimized `release-lite` (`opt-level = "z"`) plus per-segment N-API buffer copies can trail V8's TurboFan WASM JIT on long steady-state streams while still avoiding the 27.75 ms WASM compile cost and 2.38 MiB linear heap. On Bare (`bare-wasm`), native `.bare` leads across every metric.

## License

MIT
