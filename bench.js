import fs from '#fs'
import os from '#os'
import path from '#path'
import { FileSource, MemorySource, Player, nowMs } from './index.js'
import { createBenchmarkMkv } from './test/helpers/fixtures.js'

const argv =
  typeof globalThis.Bare === 'object' && globalThis.Bare && Array.isArray(globalThis.Bare.argv)
    ? globalThis.Bare.argv.slice(2)
    : typeof globalThis.process === 'object' &&
        globalThis.process &&
        Array.isArray(globalThis.process.argv)
      ? globalThis.process.argv.slice(2)
      : []

function parseArgs(args) {
  const opts = {
    file: null,
    durationSec: 180,
    rounds: 5,
    seeks: 20,
    json: false,
    compareFfmpeg: false
  }
  for (let i = 0; i < args.length; i++) {
    const a = args[i]
    if (a === '--json') opts.json = true
    else if (a === '--compare-ffmpeg') opts.compareFfmpeg = true
    else if (a === '--file' && args[i + 1]) opts.file = args[++i]
    else if (a === '--duration' && args[i + 1]) {
      opts.durationSec = Math.max(5, Number(args[++i]) | 0)
    } else if (a === '--rounds' && args[i + 1]) opts.rounds = Math.max(2, Number(args[++i]) | 0)
    else if (a === '--seeks' && args[i + 1]) opts.seeks = Math.max(4, Number(args[++i]) | 0)
  }
  return opts
}

function fnv1a64Update(hash, bytes) {
  let h = hash
  for (let i = 0; i < bytes.byteLength; i++) {
    h ^= BigInt(bytes[i])
    h = (h * 0x100000001b3n) & 0xffffffffffffffffn
  }
  return h
}

function fnv1a64Text(hash, str) {
  let h = hash
  for (let i = 0; i < str.length; i++) {
    h ^= BigInt(str.charCodeAt(i) & 0xff)
    h = (h * 0x100000001b3n) & 0xffffffffffffffffn
  }
  return h
}

function statsOf(samples) {
  const sorted = [...samples].sort((a, b) => a - b)
  const mid = sorted.length >> 1
  const median = sorted.length % 2 === 1 ? sorted[mid] : (sorted[mid - 1] + sorted[mid]) / 2
  const p95Idx = Math.min(sorted.length - 1, Math.ceil(sorted.length * 0.95) - 1)
  return {
    n: sorted.length,
    min: sorted[0],
    median,
    p95: sorted[p95Idx],
    max: sorted[sorted.length - 1]
  }
}

async function benchOpen(bytes, ext, backend, { noCache = false } = {}) {
  const t0 = nowMs()
  const player = new Player(new MemorySource(bytes, { ext }), { backend, tier: 'lite', noCache })
  try {
    const manifest = await player.open()
    const elapsedMs = nowMs() - t0
    return { elapsedMs, duration: manifest.duration || 0, container: manifest.container }
  } finally {
    await player.destroy()
  }
}

async function benchStream(bytes, ext, backend, { computeChecksum = false } = {}) {
  const t0 = nowMs()
  const player = new Player(new MemorySource(bytes, { ext }), { backend, tier: 'lite' })
  let checksum = 0xcbf29ce484222325n
  let videoSegs = 0
  let audioChunks = 0
  let subCues = 0
  let outBytes = 0
  let peakStats = null
  try {
    const manifest = await player.open()
    const firstSub = (manifest.tracks || []).find((t) => t.kind === 'subtitle')
    await player.configure({
      mode: manifest.mseType ? 'mse' : 'software',
      subtitle: firstSub ? firstSub.stream : false
    })
    for await (const seg of player.stream()) {
      if (computeChecksum) checksum = fnv1a64Text(checksum, seg.kind)
      if (seg.kind === 'mse-init' || seg.kind === 'mse-segment' || seg.kind === 'video-packet') {
        if (seg.kind === 'mse-segment' || seg.kind === 'video-packet') videoSegs++
        outBytes += seg.data.byteLength
        if (computeChecksum) checksum = fnv1a64Update(checksum, seg.data)
      } else if (
        seg.kind === 'audio-planar-f32' ||
        seg.kind === 'mse-audio-init' ||
        seg.kind === 'mse-audio-segment'
      ) {
        if (seg.kind !== 'mse-audio-init') audioChunks++
        outBytes += seg.data.byteLength
        if (computeChecksum) checksum = fnv1a64Update(checksum, seg.data)
      } else if (seg.kind === 'sub-text') {
        subCues++
        if (computeChecksum) checksum = fnv1a64Text(checksum, seg.text || '')
      } else if (seg.data) {
        outBytes += seg.data.byteLength
        if (computeChecksum) checksum = fnv1a64Update(checksum, seg.data)
      }
    }
    peakStats = player.memoryStats()
  } finally {
    await player.destroy()
  }
  return {
    elapsedMs: nowMs() - t0,
    checksum: computeChecksum ? checksum.toString(16).padStart(16, '0') : null,
    videoSegs,
    audioChunks,
    subCues,
    outBytes,
    wasmLinearBytes: peakStats ? peakStats.wasmLinearBytes : 0,
    cachedBytes: peakStats ? peakStats.cachedBytes : 0
  }
}

async function benchSeek(bytes, ext, backend, seeks) {
  const player = new Player(new MemorySource(bytes, { ext }), { backend, tier: 'lite' })
  try {
    const manifest = await player.open()
    await player.configure({ mode: manifest.mseType ? 'mse' : 'software', subtitle: false })
    const dur = Math.max(1, manifest.duration || 10)
    const t0 = nowMs()
    let landedCount = 0
    for (let i = 0; i < seeks; i++) {
      const target = ((i + 1) / (seeks + 1)) * dur * 0.9
      await player.seek(target)
      for (let s = 0; s < 32; s++) {
        const seg = await player.nextSegment()
        if (!seg) break
        if (seg.kind === 'mse-segment' || seg.kind === 'audio-planar-f32') {
          landedCount++
          break
        }
      }
    }
    const elapsedMs = nowMs() - t0
    return { elapsedMs, msPerSeek: elapsedMs / seeks, landedCount }
  } finally {
    await player.destroy()
  }
}

async function runAlternating(rounds, fn) {
  // Warmup both backends once before timing
  await fn('native')
  await fn('wasm')

  const nativeRuns = []
  const wasmRuns = []
  // Alternating A/B/B/A order cancels thermal/cache drift
  for (let r = 0; r < rounds; r++) {
    const order =
      r % 2 === 0 ? ['native', 'wasm', 'wasm', 'native'] : ['wasm', 'native', 'native', 'wasm']
    for (const backend of order) {
      const res = await fn(backend)
      if (backend === 'native') nativeRuns.push(res)
      else wasmRuns.push(res)
    }
  }
  return { nativeRuns, wasmRuns }
}

function runtimeName() {
  if (typeof globalThis.Bare === 'object' && globalThis.Bare) {
    return `Bare ${globalThis.Bare.version || ''}`.trim()
  }
  if (typeof globalThis.process === 'object' && globalThis.process && globalThis.process.versions) {
    return `Node ${globalThis.process.versions.node}`
  }
  return 'Unknown'
}

function fmt(n, digits = 2) {
  return Number.isFinite(n) ? n.toFixed(digits) : '-'
}

async function benchFfmpegComparison(bytes, ext, rounds) {
  if (typeof globalThis.Bare === 'object' && globalThis.Bare) return null
  const cp = await import('node:child_process')
  let version = null
  try {
    const out = cp.execFileSync('ffmpeg', ['-version'], {
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'pipe']
    })
    version = out.split('\n')[0].trim()
  } catch {
    return null
  }
  const tmpFile = path.join(
    os.tmpdir(),
    `bare-player-bench-${Date.now()}-${Math.random().toString(16).slice(2)}.${ext}`
  )
  fs.writeFileSync(tmpFile, bytes)
  try {
    const runFilePlayer = async (backend) => {
      const t0 = nowMs()
      const p = new Player(new FileSource(tmpFile, { ext }), {
        backend,
        tier: 'lite',
        ownSource: true
      })
      try {
        const m = await p.open()
        await p.configure({ mode: m.mseType ? 'mse' : 'software', subtitle: false })
        let outBytes = 0
        for await (const seg of p.stream()) if (seg.data) outBytes += seg.data.byteLength
        return { elapsedMs: nowMs() - t0, outBytes }
      } finally {
        await p.destroy()
      }
    }
    const nullSink = os.platform() === 'win32' ? 'NUL' : '/dev/null'
    const makeFfmpegArgs = (threads, logLevel = 'error') => [
      '-y',
      '-v',
      logLevel,
      '-nostdin',
      ...(threads ? ['-threads', String(threads)] : []),
      '-i',
      tmpFile,
      '-map',
      '0:v:0',
      '-c:v',
      'copy',
      '-movflags',
      '+frag_keyframe+empty_moov+default_base_moof',
      '-f',
      'mp4',
      nullSink,
      '-map',
      '0:a:0',
      '-c:a',
      'pcm_f32le',
      '-f',
      'f32le',
      nullSink
    ]
    const runFfmpeg = (threads, { verify = false } = {}) => {
      const args = makeFfmpegArgs(threads, verify ? 'info' : 'error')
      const t0 = nowMs()
      const res = cp.spawnSync('ffmpeg', args, {
        encoding: 'utf8',
        stdio: ['ignore', 'ignore', 'pipe']
      })
      const elapsedMs = nowMs() - t0
      if (res.error) throw res.error
      if (res.status !== 0) {
        throw new Error(`ffmpeg exited ${res.status}: ${(res.stderr || '').trim()}`)
      }
      if (verify) {
        const stderr = res.stderr || ''
        if (/already exists|Exiting\./i.test(stderr) || !/audio:\s*[1-9]\d*/i.test(stderr)) {
          throw new Error(
            `ffmpeg verification failed (did not decode audio): ${stderr.slice(-400)}`
          )
        }
      } else if (res.stderr && res.stderr.trim().length > 0) {
        throw new Error(`ffmpeg reported error: ${res.stderr.trim()}`)
      }
      return { elapsedMs }
    }

    const warmNative = await runFilePlayer('native')
    await runFilePlayer('wasm')
    runFfmpeg(1, { verify: true })
    runFfmpeg(0, { verify: true })

    const nativeTimes = []
    const wasmTimes = []
    const ff1Times = []
    const ffAutoTimes = []
    for (let r = 0; r < rounds; r++) {
      nativeTimes.push((await runFilePlayer('native')).elapsedMs)
      wasmTimes.push((await runFilePlayer('wasm')).elapsedMs)
      ff1Times.push(runFfmpeg(1).elapsedMs)
      ffAutoTimes.push(runFfmpeg(0).elapsedMs)
    }
    return {
      version,
      outBytes: warmNative.outBytes,
      nativeFileMs: statsOf(nativeTimes),
      wasmFileMs: statsOf(wasmTimes),
      ffmpegSingleThreadMs: statsOf(ff1Times),
      ffmpegAutoThreadsMs: statsOf(ffAutoTimes)
    }
  } finally {
    fs.rmSync(tmpFile, { force: true })
  }
}

const opts = parseArgs(argv)
const mediaBytes = opts.file ? fs.readFileSync(opts.file) : createBenchmarkMkv(opts.durationSec)
const ext = opts.file ? path.extname(opts.file).replace(/^\./, '').toLowerCase() || 'mkv' : 'mkv'

// Verify native backend availability and byte-identical output parity (untimed)
const parityNative = await benchStream(mediaBytes, ext, 'native', { computeChecksum: true })
const parityWasm = await benchStream(mediaBytes, ext, 'wasm', { computeChecksum: true })
if (parityNative.checksum !== parityWasm.checksum) {
  throw new Error(
    `Parity mismatch between native (${parityNative.checksum}) and wasm (${parityWasm.checksum})`
  )
}
if (
  parityNative.videoSegs !== parityWasm.videoSegs ||
  parityNative.audioChunks !== parityWasm.audioChunks ||
  parityNative.subCues !== parityWasm.subCues ||
  parityNative.outBytes !== parityWasm.outBytes
) {
  throw new Error('Segment count/byte parity mismatch between native and wasm')
}

const coldOpenRes = await runAlternating(Math.min(opts.rounds, 3), (b) =>
  benchOpen(mediaBytes, ext, b, { noCache: true })
)
const openRes = await runAlternating(opts.rounds, (b) => benchOpen(mediaBytes, ext, b))
const streamRes = await runAlternating(opts.rounds, (b) => benchStream(mediaBytes, ext, b))
const seekRes = await runAlternating(opts.rounds, (b) => benchSeek(mediaBytes, ext, b, opts.seeks))

const refNative = streamRes.nativeRuns[0]
const refWasm = streamRes.wasmRuns[0]
for (const run of [...streamRes.nativeRuns, ...streamRes.wasmRuns]) {
  if (
    run.videoSegs !== parityNative.videoSegs ||
    run.audioChunks !== parityNative.audioChunks ||
    run.subCues !== parityNative.subCues ||
    run.outBytes !== parityNative.outBytes
  ) {
    throw new Error('Timed run output count mismatch against verified parity baseline')
  }
}

const mediaDuration = openRes.nativeRuns[0].duration
const coldOpenNative = statsOf(coldOpenRes.nativeRuns.map((r) => r.elapsedMs))
const coldOpenWasm = statsOf(coldOpenRes.wasmRuns.map((r) => r.elapsedMs))
const openNative = statsOf(openRes.nativeRuns.map((r) => r.elapsedMs))
const openWasm = statsOf(openRes.wasmRuns.map((r) => r.elapsedMs))
const streamNative = statsOf(streamRes.nativeRuns.map((r) => r.elapsedMs))
const streamWasm = statsOf(streamRes.wasmRuns.map((r) => r.elapsedMs))
const seekNative = statsOf(seekRes.nativeRuns.map((r) => r.msPerSeek))
const seekWasm = statsOf(seekRes.wasmRuns.map((r) => r.msPerSeek))

const outMiB = refNative.outBytes / (1024 * 1024)
const report = {
  env: {
    runtime: runtimeName(),
    platform: `${os.platform()}-${os.arch()}`,
    cpus: typeof os.cpus === 'function' ? os.cpus().length : null,
    loadavg: typeof os.loadavg === 'function' ? os.loadavg().map((x) => Number(x.toFixed(2))) : null
  },
  workload: {
    source: opts.file || `synthetic-${opts.durationSec}s-mkv`,
    inputBytes: mediaBytes.byteLength,
    outputBytes: refNative.outBytes,
    durationSec: mediaDuration,
    videoSegs: refNative.videoSegs,
    audioChunks: refNative.audioChunks,
    subCues: refNative.subCues,
    parityChecksum: parityNative.checksum,
    samplesPerBackend: opts.rounds * 2,
    seeksPerRun: opts.seeks
  },
  coldOpenMs: {
    native: coldOpenNative,
    wasm: coldOpenWasm,
    speedup: coldOpenWasm.median / coldOpenNative.median
  },
  openMs: {
    native: openNative,
    wasm: openWasm,
    speedup: openWasm.median / openNative.median
  },
  streamMs: {
    native: streamNative,
    wasm: streamWasm,
    speedup: streamWasm.median / streamNative.median,
    nativeOutMiBps: outMiB / (streamNative.median / 1000),
    wasmOutMiBps: outMiB / (streamWasm.median / 1000),
    nativeRealtimeX: mediaDuration / (streamNative.median / 1000),
    wasmRealtimeX: mediaDuration / (streamWasm.median / 1000)
  },
  seekMs: {
    native: seekNative,
    wasm: seekWasm,
    speedup: seekWasm.median / seekNative.median
  },
  memory: {
    nativeWasmLinearBytes: refNative.wasmLinearBytes,
    wasmLinearBytes: refWasm.wasmLinearBytes,
    nativeCachedBytes: refNative.cachedBytes,
    wasmCachedBytes: refWasm.cachedBytes
  },
  ffmpeg: opts.compareFfmpeg ? await benchFfmpegComparison(mediaBytes, ext, opts.rounds) : null
}

if (opts.json) {
  console.log(JSON.stringify(report, null, 2))
} else {
  const { env, workload } = report
  console.log(
    `bare-player benchmark | ${env.runtime} | ${env.platform} | n=${workload.samplesPerBackend} (A/B/B/A)`
  )
  console.log(
    `Workload: ${workload.source} (${(workload.inputBytes / 1024).toFixed(1)} KiB in -> ${outMiB.toFixed(2)} MiB out, ${workload.durationSec.toFixed(1)}s, ${workload.videoSegs}v/${workload.audioChunks}a/${workload.subCues}s, parity=${workload.parityChecksum})`
  )
  console.log('')
  console.log('| Operation | Native `.bare` (median) | WASM `lite` (median) | Native speedup |')
  console.log('| --- | ---: | ---: | ---: |')
  console.log(
    `| Cold open + probe (\`noCache\`) | ${fmt(coldOpenNative.median)} ms | ${fmt(coldOpenWasm.median)} ms | ${fmt(report.coldOpenMs.speedup)}x |`
  )
  console.log(
    `| Warm open + probe | ${fmt(openNative.median)} ms | ${fmt(openWasm.median)} ms | ${fmt(report.openMs.speedup)}x |`
  )
  console.log(
    `| Full remux + FLAC decode (${workload.durationSec.toFixed(0)}s) | ${fmt(streamNative.median)} ms (${fmt(report.streamMs.nativeOutMiBps, 1)} MiB/s, ${fmt(report.streamMs.nativeRealtimeX, 0)}x RT) | ${fmt(streamWasm.median)} ms (${fmt(report.streamMs.wasmOutMiBps, 1)} MiB/s, ${fmt(report.streamMs.wasmRealtimeX, 0)}x RT) | ${fmt(report.streamMs.speedup)}x |`
  )
  console.log(
    `| Random seek + 1st segment (${opts.seeks} seeks) | ${fmt(seekNative.median, 3)} ms/seek | ${fmt(seekWasm.median, 3)} ms/seek | ${fmt(report.seekMs.speedup)}x |`
  )
  console.log(
    `| WASM linear heap | 0 MiB | ${fmt(report.memory.wasmLinearBytes / (1024 * 1024), 2)} MiB | - |`
  )
  if (report.ffmpeg) {
    const ff = report.ffmpeg
    console.log('')
    console.log(`FFmpeg CLI comparison (FileSource vs ${ff.version}, n=${opts.rounds}):`)
    console.log('| Engine | Median wall time | Throughput (out) | Real-time speed |')
    console.log('| --- | ---: | ---: | ---: |')
    const ffOutMiB = (ff.outBytes || refNative.outBytes) / (1024 * 1024)
    const row = (label, med) =>
      `| ${label} | ${fmt(med)} ms | ${fmt(ffOutMiB / (med / 1000), 1)} MiB/s | ${fmt(mediaDuration / (med / 1000), 0)}x RT |`
    console.log(row('`bare-player` native `.bare` (1 thread, in-process)', ff.nativeFileMs.median))
    console.log(row('`bare-player` WASM `lite` (1 thread, in-process)', ff.wasmFileMs.median))
    console.log(
      row('`ffmpeg` CLI (`-threads 1`, includes process spawn)', ff.ffmpegSingleThreadMs.median)
    )
    console.log(
      row('`ffmpeg` CLI (default threads, includes process spawn)', ff.ffmpegAutoThreadsMs.median)
    )
  }
}
