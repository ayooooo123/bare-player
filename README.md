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

By default, `seek` returns the time of the keyframe where playback restarts. For a precise seek in software mode, use `await player.seek(timeSec, { snapKeyframe: false })`. This returns the requested time in seconds. Read `pts` on the next video segment for the actual picture time.

When you build the engine from source, a short backward seek can reuse a picture from the previous seek. This speeds up the preview. When playback resumes, the decoder still needs to rebuild its references before it can deliver the next picture.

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

For CPU decoding on Linux x64, run `FFMPEG_DIR=/path/to/prefix ./native/build.sh linux-x64 ffmpeg` with FFmpeg headers and shared libraries for H.264, HEVC and AV1 (libdav1d). Make those libraries available to the loader at runtime. Pass `backend: 'native'`, `tier: 'full'` and `nativePath` set to the absolute path of `native/target/x86_64-unknown-linux-gnu/release/bare-player-ffmpeg.bare`. Select `mode: 'software'` when you configure the player. The published prebuilds and WASM tiers do not require FFmpeg.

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

Same MKV input on disk (H.264 video remuxed to fragmented MP4 + 48 kHz stereo FLAC decoded to 32-bit float PCM, `n=5` median after verified warmup; `n=3` on 422 MiB 600 s real file):

| Workload                                                       | Engine                                                    | Median wall time | Output throughput | Real-time speed |
| -------------------------------------------------------------- | --------------------------------------------------------- | ---------------: | ----------------: | --------------: |
| Synthetic 180 s MKV (28.18 MiB out)                            | `bare-player` native `.bare` (1 thread, in-process)       |     **23.06 ms** | **1,221.9 MiB/s** |   **7,804x RT** |
| Synthetic 180 s MKV (28.18 MiB out)                            | `bare-player` WASM `lite` (1 thread, in-process)          |         31.09 ms |       906.5 MiB/s |       5,790x RT |
| Synthetic 180 s MKV (28.18 MiB out)                            | `ffmpeg 9.0.2` CLI (`-threads 1`, incl. process spawn)    |        114.88 ms |       245.3 MiB/s |       1,567x RT |
| Synthetic 600 s MKV (93.94 MiB out)                            | `bare-player` native `.bare` (1 thread, in-process)       |     **70.59 ms** | **1,330.8 MiB/s** |   **8,500x RT** |
| Synthetic 600 s MKV (93.94 MiB out)                            | `bare-player` WASM `lite` (1 thread, in-process)          |         97.05 ms |       968.0 MiB/s |       6,182x RT |
| Synthetic 600 s MKV (93.94 MiB out)                            | `ffmpeg 9.0.2` CLI (`-threads 1`, incl. process spawn)    |        263.26 ms |       356.8 MiB/s |       2,279x RT |
| Real 60 s 720p H.264 + FLAC L5 (42.2 MiB in / 50.7 MiB out)    | `bare-player` native `.bare` (1 thread, in-process)       |    **123.65 ms** |   **410.0 MiB/s** |     **485x RT** |
| Real 60 s 720p H.264 + FLAC L5 (42.2 MiB in / 50.7 MiB out)    | `bare-player` WASM `lite` (1 thread, in-process)          |        164.40 ms |       308.4 MiB/s |         365x RT |
| Real 60 s 720p H.264 + FLAC L5 (42.2 MiB in / 50.7 MiB out)    | `ffmpeg 9.0.2` CLI (`-threads 1`, incl. process spawn)    |        136.85 ms |       370.4 MiB/s |         438x RT |
| Real 60 s 720p H.264 + FLAC L5 (42.2 MiB in / 50.7 MiB out)    | `ffmpeg 9.0.2` CLI (default threads, incl. process spawn) |    **101.25 ms** |   **500.7 MiB/s** |     **593x RT** |
| Real 600 s 720p H.264 + FLAC L5 (422.2 MiB in / 506.7 MiB out) | `bare-player` native `.bare` (1 thread, in-process)       |      1,205.18 ms |       420.4 MiB/s |         498x RT |
| Real 600 s 720p H.264 + FLAC L5 (422.2 MiB in / 506.7 MiB out) | `bare-player` WASM `lite` (1 thread, in-process)          |      1,551.21 ms |       326.6 MiB/s |         387x RT |
| Real 600 s 720p H.264 + FLAC L5 (422.2 MiB in / 506.7 MiB out) | `ffmpeg 9.0.2` CLI (`-threads 1`, incl. process spawn)    |    **853.86 ms** |       593.4 MiB/s |         703x RT |
| Real 600 s 720p H.264 + FLAC L5 (422.2 MiB in / 506.7 MiB out) | `ffmpeg 9.0.2` CLI (default threads, incl. process spawn) |    **527.80 ms** |   **960.0 MiB/s** |   **1,137x RT** |

In-process `bare-player` beats single-threaded `ffmpeg 9.0.2` CLI on the synthetic workloads (**3.7x–5.0x faster**) and on a real 60 s 720p H.264 + Rice/LPC FLAC L5 file (**123.7 ms vs 136.9 ms**), and sustains **~500x real-time (420 MiB/s)** single-threaded on a 422 MiB 10-minute 720p file inside a **2.0 MiB** native `.bare` binary.

### Interactive Latency & Runtime Footprint (Bare v1.38.0, 180 s MKV, `n=10`)

| Platform / CPU                          | Cold open (`.bare` / WASM) |          Full remux + FLAC decode | Random seek (20 seeks) |        WASM heap |
| --------------------------------------- | -------------------------: | --------------------------------: | ---------------------: | ---------------: |
| `darwin-arm64` (Apple M1 Pro, load 4.5) |          1.08 ms / 3.08 ms | 23.98 ms (1,175 MiB/s) / 34.52 ms |    0.225 ms / 0.259 ms | 0 MiB / 2.38 MiB |
| `linux-x64` (Intel i7-10710U, load 3.6) |         2.67 ms / 10.42 ms |   97.70 ms (289 MiB/s) / 95.45 ms |    0.397 ms / 0.694 ms | 0 MiB / 2.38 MiB |

## License

MIT
