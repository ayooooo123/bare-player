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

## Comparison

`bare-player` complements hardware video decoders (browser MSE / WebCodecs or OS decoders) by bringing a tiny, memory-safe container + audio + subtitle engine everywhere JavaScript runs:

| Engine                               | Footprint (unpacked)                                           | MKV / TS / FLAC / AC-3 / DTS / TrueHD          | SRT / ASS / PGS subs | Browser + Bare + Node              | Direct P2P (`Hyperblobs`, no HTTP proxy) | Safe-Rust codecs (no C/C++)        |
| ------------------------------------ | -------------------------------------------------------------- | ---------------------------------------------- | -------------------- | ---------------------------------- | ---------------------------------------- | ---------------------------------- |
| **`bare-player`** (`lite` + `.bare`) | **2.4 MB** (+ 2.1 MB platform `.bare`, optional 9.5 MB `full`) | Yes                                            | Yes                  | Yes                                | Yes                                      | Yes                                |
| Browser `<video>` (HTML5)            | Built-in                                                       | No (MP4/WebM subset only)                      | WebVTT only          | Browser only                       | No                                       | No (C++)                           |
| AVPlayer (iOS / macOS)               | Built-in                                                       | No (no MKV/WebM/DTS/TrueHD)                    | No ASS/PGS           | Apple OS only                      | No                                       | No (Obj-C/C++)                     |
| ExoPlayer / Media3 (Android)         | ~2-4 MB AAR                                                    | Partial (needs FFmpeg ext for AC-3/DTS/TrueHD) | Partial              | Android only                       | Custom `DataSource`                      | Java/Kotlin (+ JNI C)              |
| `@ffmpeg/core` (`0.12.10` WASM)      | **64.7 MB** (`npm view @ffmpeg/core`)                          | Yes                                            | Manual extract       | Browser / Node (no BareKit native) | Whole-file VFS copy                      | No (C/asm; threads need COOP/COEP) |
| `libVLC`                             | ~40-60 MB / platform                                           | Yes                                            | Yes                  | Native only (no browser/WASM)      | Custom callbacks                         | No (C/C++)                         |

## Benchmarks

Reproduce locally against your installed `ffmpeg` or your own media file (alternating `A/B/B/A`, byte-identical 64-bit FNV-1a output parity check across native `.bare` and WASM `lite`):

```
npm run bench
node bench.js --duration 600 --compare-ffmpeg
node bench.js --file /path/to/video.mkv --compare-ffmpeg
```

### Head-to-Head vs Native C `ffmpeg 9.0.2` (Apple M1 Pro, `darwin-arm64`, `FileSource`, Node 24.18)

Same MKV input on disk (H.264 video remuxed to fragmented MP4 + 48 kHz stereo FLAC decoded to 32-bit float PCM, `n=5` median after warmup, load 8.3):

| Workload                  | Engine                                                    | Median wall time | Output throughput | Real-time speed |
| ------------------------- | --------------------------------------------------------- | ---------------: | ----------------: | --------------: |
| 180 s MKV (28.18 MiB out) | `bare-player` native `.bare` (1 thread, in-process)       |     **29.04 ms** |       970.5 MiB/s |       6,198x RT |
| 180 s MKV (28.18 MiB out) | `bare-player` WASM `lite` (1 thread, in-process)          |         29.66 ms |       950.1 MiB/s |       6,068x RT |
| 180 s MKV (28.18 MiB out) | `ffmpeg 9.0.2` CLI (`-threads 1`, incl. process spawn)    |         46.99 ms |       599.7 MiB/s |       3,830x RT |
| 180 s MKV (28.18 MiB out) | `ffmpeg 9.0.2` CLI (default threads, incl. process spawn) |         46.45 ms |       606.7 MiB/s |       3,875x RT |
| 600 s MKV (93.94 MiB out) | `bare-player` native `.bare` (1 thread, in-process)       |         89.64 ms | **1,048.0 MiB/s** |   **6,694x RT** |
| 600 s MKV (93.94 MiB out) | `bare-player` WASM `lite` (1 thread, in-process)          |         96.52 ms |       973.3 MiB/s |       6,216x RT |
| 600 s MKV (93.94 MiB out) | `ffmpeg 9.0.2` CLI (`-threads 1`, incl. process spawn)    |         53.11 ms |     1,768.8 MiB/s |      11,298x RT |
| 600 s MKV (93.94 MiB out) | `ffmpeg 9.0.2` CLI (default threads, incl. process spawn) |     **47.04 ms** |     1,996.9 MiB/s |      12,755x RT |

In-process `bare-player` avoids CLI process spawn overhead on shorter streams (**29 ms vs 46 ms** on 180 s) and sustains **>1.0 GiB/s (~6,700x real-time)** on a 10-minute stream in pure safe Rust compiled for minimum binary size (`opt-level = "z"`), within 1.7x of single-threaded native C/NEON FFmpeg.

### Interactive Latency & Runtime Footprint (Bare v1.38.0, 180 s MKV, `n=10`)

| Platform / CPU                          | Cold open (`.bare` / WASM) |          Full remux + FLAC decode | Random seek (20 seeks) |        WASM heap |
| --------------------------------------- | -------------------------: | --------------------------------: | ---------------------: | ---------------: |
| `darwin-arm64` (Apple M1 Pro, load 6.2) |          1.03 ms / 3.52 ms |   29.62 ms (951 MiB/s) / 34.89 ms |    0.227 ms / 0.261 ms | 0 MiB / 2.38 MiB |
| `linux-x64` (Intel i7-10710U, load 3.0) |          2.33 ms / 8.84 ms | 101.80 ms (277 MiB/s) / 170.40 ms |    0.439 ms / 0.797 ms | 0 MiB / 2.38 MiB |

## License

MIT
