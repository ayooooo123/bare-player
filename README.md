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

To rebuild a prebuild from `native/`:

```
./native/build.sh <android-arm64|darwin-arm64|ios-arm64|linux-x64|win32-x64>
```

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

## License

MIT
