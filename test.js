import test from 'brittle'
import b4a from 'b4a'
import Corestore from 'corestore'
import Hyperblobs from 'hyperblobs'
import fs from '#fs'
import http from '#http'
import os from '#os'
import path from '#path'
import {
  FileSource,
  HOST_WOULD_BLOCK,
  HttpRangeSource,
  HyperblobSource,
  MemorySource,
  NativeAbi,
  Player,
  PlayerError,
  STEP_NEED_BYTES,
  STREAM_BLOCK_BYTES,
  WasmAbi,
  WasmMediaPlayer,
  compileModule,
  createAbortController,
  createPlayer,
  instantiateModule,
  loadNativeAddon
} from './index.js'
import {
  createNeedBytesMockInstance,
  generateFixtures,
  hasFourCC
} from './test/helpers/fixtures.js'

const SUPPORTED_NATIVE_HOSTS = new Set([
  'darwin-arm64',
  'ios-arm64',
  'linux-x64',
  'android-arm64',
  'win32-x64'
])
const hostKey =
  typeof globalThis.Bare === 'object' &&
  globalThis.Bare &&
  globalThis.Bare.Addon &&
  globalThis.Bare.Addon.host
    ? globalThis.Bare.Addon.host
    : `${os.platform()}-${os.arch()}`
const expectNativeHost = SUPPORTED_NATIVE_HOSTS.has(hostKey)

const fixtures = generateFixtures()

async function startRangeServer(bytes) {
  let rangeRequests = 0
  let headRequests = 0
  const srv = http.createServer((req, res) => {
    if (req.method === 'HEAD') {
      headRequests++
      res.writeHead(200, {
        'Content-Length': String(bytes.byteLength),
        'Accept-Ranges': 'bytes',
        'Content-Type': 'video/x-matroska'
      })
      res.end()
      return
    }
    const rangeHeader = req.headers.range || req.headers.Range
    if (rangeHeader) {
      rangeRequests++
      const m = /^bytes=(\d+)-(\d*)$/.exec(String(rangeHeader))
      if (!m) {
        res.writeHead(416)
        res.end()
        return
      }
      const start = Number(m[1])
      const end = m[2] ? Math.min(bytes.byteLength - 1, Number(m[2])) : bytes.byteLength - 1
      const slice = bytes.subarray(start, end + 1)
      res.writeHead(206, {
        'Content-Range': `bytes ${start}-${end}/${bytes.byteLength}`,
        'Content-Length': String(slice.byteLength),
        'Accept-Ranges': 'bytes'
      })
      res.end(b4a.from(slice.buffer, slice.byteOffset, slice.byteLength))
      return
    }
    res.writeHead(200, { 'Content-Length': String(bytes.byteLength) })
    res.end(b4a.from(bytes.buffer, bytes.byteOffset, bytes.byteLength))
  })
  await new Promise((resolve) => srv.listen(0, '127.0.0.1', resolve))
  const addr = srv.address()
  return {
    url: `http://127.0.0.1:${addr.port}/sample.mkv`,
    stats: () => ({ rangeRequests, headRequests }),
    close: () => new Promise((resolve) => srv.close(() => resolve()))
  }
}

test('MemorySource: MKV + MP4 fMP4 MSE remuxing, stream(), seek(), selectAudio(), selectSubtitle(), memoryStats(), destroy()', async (t) => {
  t.is(Player, WasmMediaPlayer)

  const mkvSource = new MemorySource(fixtures.mkvBytes, { ext: 'mkv' })
  const player = createPlayer(mkvSource)
  t.teardown(() => player.destroy())

  const manifest = await player.open()
  t.is(manifest.tier, 'lite')
  t.is(manifest.container, 'matroska')
  t.ok(manifest.duration >= 2.5, `expected duration >= 2.5s, got ${manifest.duration}`)
  t.ok(manifest.mseType && manifest.mseType.includes('avc1'), 'expected H.264 mseType')

  const audioTracks = manifest.tracks.filter((tr) => tr.kind === 'audio')
  const subTracks = manifest.tracks.filter((tr) => tr.kind === 'subtitle')
  t.is(audioTracks.length, 2, 'expected 2 audio tracks')
  t.is(subTracks.length, 1, 'expected 1 subtitle track')

  const cfg = await player.configure({
    mode: 'mse',
    audioMse: true,
    subtitle: subTracks[0].stream
  })
  t.is(cfg.tier, 'lite')

  const seen = {
    mseInit: 0,
    mseSeg: 0,
    mseAudioInit: 0,
    mseAudioSeg: 0,
    subText: []
  }

  for await (const seg of player.stream()) {
    t.ok(seg.data instanceof Uint8Array && seg.data.byteLength > 0)
    if (seg.kind === 'mse-init') {
      seen.mseInit++
      t.ok(hasFourCC(seg.data, 'ftyp') && hasFourCC(seg.data, 'moov'), 'MSE init ftyp+moov')
    } else if (seg.kind === 'mse-segment') {
      seen.mseSeg++
      t.ok(hasFourCC(seg.data, 'moof') && hasFourCC(seg.data, 'mdat'), 'MSE segment moof+mdat')
    } else if (seg.kind === 'mse-audio-init') {
      seen.mseAudioInit++
      t.ok(hasFourCC(seg.data, 'ftyp'), 'Audio MSE init ftyp')
    } else if (seg.kind === 'mse-audio-segment') {
      seen.mseAudioSeg++
      t.ok(hasFourCC(seg.data, 'moof'), 'Audio MSE segment moof')
    } else if (seg.kind === 'sub-text') {
      seen.subText.push(seg.text)
    }
  }

  t.is(seen.mseInit, 1, 'expected 1 MSE video init segment')
  t.ok(seen.mseSeg >= 2, `expected >= 2 MSE video segments, got ${seen.mseSeg}`)
  t.is(seen.mseAudioInit, 1, 'expected 1 MSE audio init segment')
  t.ok(seen.mseAudioSeg >= 1, `expected >= 1 MSE audio segments, got ${seen.mseAudioSeg}`)
  t.ok(
    seen.subText.some((text) => text.includes('Hello BarePlayer')),
    'expected SRT subtitle cue'
  )

  const landed = await player.seek(1.0)
  t.ok(landed >= 0 && landed <= 1.5, `expected landed seek near 1.0s, got ${landed}`)
  const postSeekInit = await player.nextSegment()
  t.ok(postSeekInit !== null)
  t.is(postSeekInit.kind, 'mse-init')

  t.ok(player.selectSubtitle(-1, landed) >= 0)
  t.ok(player.selectSubtitle(subTracks[0].stream, landed) >= 0)

  const audioRes = await player.selectAudio(audioTracks[1].stream, { timeSec: 1.0 })
  t.is(audioRes.audio, audioTracks[1].stream)

  const stats = player.memoryStats()
  t.is(stats.tier, 'lite')
  if (stats.backend === 'wasm') t.ok(stats.wasmLinearBytes > 0)
  else t.is(stats.wasmLinearBytes, 0)
  t.ok(stats.cachedBlocks >= 1)
  t.ok(stats.cachedBytes > 0)
  t.ok(stats.bytesRead >= fixtures.mkvBytes.byteLength)

  await player.destroy()
  const afterStats = player.memoryStats()
  t.is(afterStats.wasmLinearBytes, 0)
  t.is(afterStats.cachedBlocks, 0)
  t.is(player.destroyed, true)

  const mp4Source = new MemorySource(fixtures.mp4Bytes, { ext: 'mp4' })
  const mp4Player = createPlayer(mp4Source)
  t.teardown(() => mp4Player.destroy())

  const mp4Manifest = await mp4Player.open()
  t.is(mp4Manifest.container, 'mp4')
  t.is(mp4Manifest.tier, 'lite')
  await mp4Player.configure({ mode: 'mse' })

  const ctl = createAbortController()
  let pulled = 0
  await t.exception(async () => {
    for await (const seg of mp4Player.stream({ signal: ctl.signal })) {
      t.ok(seg.data.byteLength > 0)
      pulled++
      if (pulled === 2) ctl.abort('stop-early')
    }
  }, /stop-early/)
  t.is(pulled, 2)
})

test('FileSource: reads MKV from local file via bare-fs / node:fs with sync random access', async (t) => {
  const dir = await t.tmp()
  const mkvPath = path.join(dir, 'sample.mkv')
  fs.writeFileSync(mkvPath, fixtures.mkvBytes)

  const fileSource = new FileSource(mkvPath)
  const player = createPlayer(fileSource, { ownSource: true })
  t.teardown(() => player.destroy())

  const manifest = await player.open()
  t.is(manifest.container, 'matroska')
  t.is(manifest.tier, 'lite')
  await player.configure({ mode: 'mse' })

  let mseSegs = 0
  let audioChunks = 0
  for await (const seg of player.stream()) {
    if (seg.kind === 'mse-segment') mseSegs++
    else if (seg.kind === 'audio-planar-f32') {
      audioChunks++
      t.is(seg.channels, 2)
      t.ok(seg.rate > 0 && seg.samples > 0)
    }
  }
  t.ok(mseSegs >= 2, `expected >= 2 MSE video segments, got ${mseSegs}`)
  t.ok(audioChunks >= 1, `expected >= 1 planar f32 audio chunks, got ${audioChunks}`)

  let streamedBytes = 0
  for await (const chunk of fileSource.createReadStream(0, 4096)) {
    streamedBytes += chunk.byteLength
  }
  t.is(streamedBytes, 4096)
})

test('HyperblobSource: stores MKV in Corestore + Hyperblobs and remuxes fMP4 segments (async-only, no readSync)', async (t) => {
  const storeDir = await t.tmp()
  const store = new Corestore(storeDir)
  t.teardown(() => store.close())

  const core = store.get({ name: 'mkv-blobs' })
  const blobs = new Hyperblobs(core, { blockSize: 16 * 1024 })
  await blobs.ready()
  const blobId = await blobs.put(b4a.from(fixtures.mkvBytes))

  const coreSource = new HyperblobSource(core, blobId, { ext: 'mkv' })
  t.is(typeof coreSource.readSync, 'undefined', 'HyperblobSource must be async-only')

  const player = createPlayer(coreSource, {
    headProbeBytes: 64 * 1024,
    tailProbeBytes: 0
  })
  t.teardown(() => player.destroy())

  const manifest = await player.open()
  t.is(manifest.container, 'matroska')
  t.is(manifest.tier, 'lite')
  await player.configure({ mode: 'mse' })

  let initCount = 0
  let segCount = 0
  for await (const seg of player.stream()) {
    if (seg.kind === 'mse-init') initCount++
    if (seg.kind === 'mse-segment') {
      segCount++
      t.ok(hasFourCC(seg.data, 'moof'))
    }
  }
  t.is(initCount, 1)
  t.ok(segCount >= 2, `expected >= 2 fMP4 segments from Hyperblob, got ${segCount}`)

  const landed = await player.seek(1.5)
  t.ok(landed >= 0 && landed <= 2.5)
  const firstAfterSeek = await player.nextSegment()
  t.ok(firstAfterSeek !== null)

  const stats = player.memoryStats()
  t.is(stats.syncReads, 0, 'HyperblobSource must use zero sync reads')
  t.ok(stats.asyncReads >= 1)

  const blobsSource = new HyperblobSource(blobs, blobId, { ext: 'mkv' })
  t.teardown(() => blobsSource.close())
  t.is(await blobsSource.size(), fixtures.mkvBytes.byteLength)
  t.alike([...(await blobsSource.read(0, 4))], [0x1a, 0x45, 0xdf, 0xa3])
})

test('HttpRangeSource: streams MKV over local HTTP Range server via bare-http1 / fetch', async (t) => {
  const srv = await startRangeServer(fixtures.mkvBytes)
  t.teardown(() => srv.close())

  const source = new HttpRangeSource(srv.url)
  const player = createPlayer(source, { ownSource: true })
  t.teardown(() => player.destroy())

  const manifest = await player.open()
  t.is(manifest.container, 'matroska')
  t.is(manifest.tier, 'lite')
  await player.configure({ mode: 'mse' })

  let mseInit = 0
  let mseSeg = 0
  for await (const seg of player.stream()) {
    if (seg.kind === 'mse-init') mseInit++
    if (seg.kind === 'mse-segment') mseSeg++
  }
  t.is(mseInit, 1)
  t.ok(mseSeg >= 2)
  t.ok(srv.stats().rangeRequests >= 1, 'expected HTTP Range requests')
})

test('Automatic lite -> full WASM upgrade on STEP_NEEDS_FULL (WAV container + software H.264 decode)', async (t) => {
  const wavSource = new MemorySource(fixtures.wavBytes, { ext: 'wav' })
  const wavPlayer = createPlayer(wavSource)
  t.teardown(() => wavPlayer.destroy())

  t.is(wavPlayer.tier, 'lite')
  const manifest = await wavPlayer.open()
  t.is(wavPlayer.tier, 'full', 'WAV must auto-upgrade from lite to full on open()')
  t.is(wavPlayer.backend, 'wasm', 'full upgrade must switch to full WASM backend')
  t.is(manifest.tier, 'full')
  t.is(manifest.container, 'wav')

  await wavPlayer.configure({ mode: 'software' })
  let audioChunks = 0
  for await (const seg of wavPlayer.stream()) {
    if (seg.kind === 'audio-planar-f32') {
      audioChunks++
      t.is(seg.channels, 2)
      t.is(seg.rate, 16000)
      t.ok(seg.samples > 0)
    }
  }
  t.ok(audioChunks >= 2, `expected >= 2 decoded WAV audio chunks, got ${audioChunks}`)

  const mkvSource = new MemorySource(fixtures.mkvBytes, { ext: 'mkv' })
  const swPlayer = createPlayer(mkvSource)
  t.teardown(() => swPlayer.destroy())

  const swManifest = await swPlayer.open()
  t.is(swManifest.tier, 'lite')
  if (expectNativeHost) {
    t.is(swPlayer.backend, 'native', `expected auto backend to open in native lite on ${hostKey}`)
  }
  const cfg = await swPlayer.configure({ mode: 'software' })
  t.is(cfg.tier, 'full', 'software video decode must auto-upgrade to full on configure()')
  t.is(swPlayer.backend, 'wasm', 'software video decode upgrade must switch to full WASM')

  let frames = 0
  for await (const seg of swPlayer.stream()) {
    if (seg.kind === 'video-yuv420' || seg.kind === 'video-rgba') {
      frames++
      t.is(seg.width, 16)
      t.is(seg.height, 16)
      if (frames >= 3) break
    }
  }
  t.ok(frames >= 3, `expected >= 3 decoded H.264 YUV/RGBA frames, got ${frames}`)

  const fakeAvi = b4a.from(
    'RIFF\x24\x00\x00\x00AVI LIST\x10\x00\x00\x00hdrlavih\x00\x00\x00\x00',
    'binary'
  )
  const strictPlayer = createPlayer(new MemorySource(fakeAvi, { ext: 'avi' }), {
    autoUpgrade: false
  })
  t.teardown(() => strictPlayer.destroy())

  let caught = null
  try {
    await strictPlayer.open()
  } catch (err) {
    caught = err
  }
  t.ok(caught instanceof PlayerError, 'expected PlayerError instance')
  t.is(caught && caught.code, 'NEEDS_FULL', 'expected NEEDS_FULL error when autoUpgrade=false')
})

test('HOST_WOULD_BLOCK / STEP_NEED_BYTES async fetch-and-retry state machine (open, seek, step)', async (t) => {
  const totalBytes = 4 * STREAM_BLOCK_BYTES
  const fakeBytes = new Uint8Array(totalBytes)
  for (let i = 0; i < 16; i++) {
    fakeBytes[3 * STREAM_BLOCK_BYTES + i] = 0xa0 + i
  }

  const fetchedRanges = []
  const asyncOnlySource = {
    ext: 'mkv',
    size() {
      return Promise.resolve(totalBytes)
    },
    read(offset, length) {
      fetchedRanges.push([offset, length])
      return Promise.resolve(fakeBytes.subarray(offset, Math.min(totalBytes, offset + length)))
    }
  }

  let mockRef = null
  const player = new Player(asyncOnlySource, {
    backend: 'wasm',
    headProbeBytes: 64 * 1024,
    tailProbeBytes: 0,
    instantiate: (_tier, imports) => {
      mockRef = createNeedBytesMockInstance(fakeBytes, imports)
      return Promise.resolve({ exports: mockRef.exports })
    }
  })
  t.teardown(() => player.destroy())

  const manifest = await player.open()
  t.is(manifest.container, 'matroska')
  await player.configure({ mode: 'mse' })

  const landed = await player.seek(4.25)
  t.is(landed, 4.25)

  const seg = await player.nextSegment()
  t.ok(seg !== null)
  t.is(seg.kind, 'mse-segment')
  t.is(seg.pts, 4.25)
  t.is(seg.data.byteLength, 16)
  t.is(seg.data[0], 0xa0)
  t.is(seg.data[15], 0xaf)

  t.is(await player.nextSegment(), null)

  const counts = mockRef.counts()
  t.is(counts.openCalls, 2, 'open must retry once after STEP_NEED_BYTES')
  t.is(counts.seekCalls, 2, 'seek must retry once after STEP_NEED_BYTES')
  t.is(counts.stepCalls, 3, 'step must retry after STEP_NEED_BYTES, emit segment, then EOF')

  const stats = player.memoryStats()
  t.is(stats.wouldBlockRetries, 3, 'expected 3 wouldBlockRetries (open + seek + step)')
  t.is(stats.syncReads, 0)
  t.ok(fetchedRanges.length >= 4)
})

test('live bundled lite WASM: HOST_WOULD_BLOCK -> STEP_NEED_BYTES (-3), pt_cache_miss_offset, pt_cache_bytes', async (t) => {
  const mkv = fixtures.mkvBytes
  let hostReadCalls = 0
  const mod = await compileModule({ tier: 'lite' })
  const instance = await instantiateModule(mod, {
    env: {
      host_stream_len: () => BigInt(mkv.byteLength),
      host_read_at: () => {
        hostReadCalls++
        return HOST_WOULD_BLOCK
      }
    }
  })
  const abi = new WasmAbi(instance)
  t.teardown(() => {
    abi.close()
    abi.clearAll()
    abi.dispose()
  })

  t.is(typeof abi.exports.pt_cache_miss_offset, 'function')
  t.is(typeof abi.exports.pt_cache_miss_len, 'function')
  t.is(typeof abi.exports.pt_cache_bytes, 'function')

  abi.clearAll()
  abi.setStreamLen(mkv.byteLength)
  t.is(abi.cacheBytes(), 0)

  const openEmpty = abi.open('mkv')
  t.is(openEmpty.rc, STEP_NEED_BYTES)
  t.is(abi.cacheMissOffset(), 0)
  t.ok(abi.cacheMissLen() > 0)
  t.ok(hostReadCalls >= 1)

  const partialLen = Math.min(64, Math.floor(mkv.byteLength / 2))
  abi.setHead(mkv.subarray(0, partialLen))
  const partialCachedBytes = abi.exports.pt_cache_bytes() >>> 0
  t.ok(partialCachedBytes >= partialLen)
  t.is(abi.cacheBytes(), partialCachedBytes)

  const openPartial = abi.open('mkv')
  t.is(openPartial.rc, STEP_NEED_BYTES)
  t.ok(abi.cacheMissOffset() >= partialLen)
  t.ok(abi.cacheMissLen() > 0)

  const readsBeforeFull = hostReadCalls
  abi.setHead(mkv)
  const fullCachedBytes = abi.exports.pt_cache_bytes() >>> 0
  t.ok(fullCachedBytes > partialCachedBytes && fullCachedBytes >= mkv.byteLength)

  const openFull = abi.open('mkv')
  t.is(openFull.rc, 0)
  t.is(openFull.payload.container, 'matroska')
  t.is(hostReadCalls, readsBeforeFull)

  abi.clearAll()
  t.is(abi.exports.pt_cache_bytes() >>> 0, 0)
})

test('Native N-API addon vs WASM parity, concurrent instances, and live HOST_WOULD_BLOCK', async (t) => {
  const wasmPlayer = createPlayer(new MemorySource(fixtures.mkvBytes, { ext: 'mkv' }), {
    backend: 'wasm'
  })
  t.teardown(() => wasmPlayer.destroy())

  const wm = await wasmPlayer.open()
  t.is(wasmPlayer.backend, 'wasm')
  t.is(wm.container, 'matroska')
  await wasmPlayer.configure({ mode: 'mse' })
  wasmPlayer.setMediaBps(4_000_000)
  wasmPlayer.setNetBps(10_000_000)
  const wasmInit = await wasmPlayer.nextSegment()
  t.ok(wasmInit && wasmInit.kind === 'mse-init')
  t.ok(wasmPlayer.memoryStats().wasmLinearBytes > 0)

  const addon = loadNativeAddon({ tier: 'lite' })
  if (expectNativeHost) {
    t.ok(addon, `expected native addon to load on supported host ${hostKey}`)
  } else if (!addon) {
    return
  }

  const nativePlayer = createPlayer(new MemorySource(fixtures.mkvBytes, { ext: 'mkv' }), {
    backend: 'native'
  })
  t.teardown(() => nativePlayer.destroy())

  const nm = await nativePlayer.open()
  t.is(nativePlayer.backend, 'native')
  t.is(nm.container, 'matroska')
  await nativePlayer.configure({ mode: 'mse' })
  nativePlayer.setMediaBps(4_000_000)
  nativePlayer.setNetBps(10_000_000)
  const nativeInit = await nativePlayer.nextSegment()
  t.ok(nativeInit && nativeInit.kind === 'mse-init')
  t.is(nativeInit.data.byteLength, wasmInit.data.byteLength)
  t.is(b4a.compare(nativeInit.data, wasmInit.data), 0, 'native and WASM MSE init must match')
  t.is(nativePlayer.memoryStats().backend, 'native')
  t.is(nativePlayer.memoryStats().wasmLinearBytes, 0)

  const pA = createPlayer(new MemorySource(fixtures.mkvBytes, { ext: 'mkv' }), {
    backend: 'native'
  })
  const pB = createPlayer(new MemorySource(fixtures.mp4Bytes, { ext: 'mp4' }), {
    backend: 'native'
  })
  t.teardown(async () => {
    await pA.destroy()
    await pB.destroy()
  })

  const [mA, mB] = await Promise.all([pA.open(), pB.open()])
  t.is(mA.container, 'matroska')
  t.is(mB.container, 'mp4')
  await pA.configure({ mode: 'mse' })
  await pB.configure({ mode: 'mse' })

  const initA = await pA.nextSegment()
  const initB = await pB.nextSegment()
  const segA = await pA.nextSegment()
  const segB = await pB.nextSegment()
  t.is(initA.kind, 'mse-init')
  t.is(initB.kind, 'mse-init')
  t.ok(segA && segA.data.byteLength > 0)
  t.ok(segB && segB.data.byteLength > 0)

  const landedA = await pA.seek(1.0)
  t.ok(landedA >= 0)
  const nextB = await pB.nextSegment()
  t.ok(nextB !== null && nextB.data.byteLength > 0)

  const mkv = fixtures.mkvBytes
  let hostReadCalls = 0
  const nAbi = new NativeAbi(addon, {
    hostStreamLen: () => mkv.byteLength,
    hostReadAt: () => {
      hostReadCalls++
      return HOST_WOULD_BLOCK
    }
  })
  t.teardown(() => {
    nAbi.close()
    nAbi.clearAll()
    nAbi.dispose()
  })

  nAbi.clearAll()
  nAbi.setStreamLen(mkv.byteLength)
  t.is(nAbi.cacheBytes(), 0)

  const openEmpty = nAbi.open('mkv')
  t.is(openEmpty.rc, STEP_NEED_BYTES)
  t.is(nAbi.cacheMissOffset(), 0)
  t.ok(nAbi.cacheMissLen() > 0)
  t.ok(hostReadCalls >= 1)

  const padded = new Uint8Array(mkv.byteLength + 32)
  padded.fill(0xff)
  padded.set(mkv, 16)
  const subView = padded.subarray(16, 16 + mkv.byteLength)
  const readsBefore = hostReadCalls
  nAbi.setHead(subView)
  t.ok(nAbi.cacheBytes() >= mkv.byteLength)

  const openFull = nAbi.open('mkv')
  t.is(openFull.rc, 0)
  t.is(openFull.payload.container, 'matroska')
  t.is(hostReadCalls, readsBefore)
})
