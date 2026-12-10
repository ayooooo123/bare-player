import { MemorySource, Player } from 'bare-player'
import { generateFixtures } from '/test/helpers/fixtures.js'

const { document, Option } = globalThis

const el = {
  dropzone: document.getElementById('dropzone'),
  fileInput: document.getElementById('file-input'),
  btnMkv: document.getElementById('btn-sample-mkv'),
  btnWav: document.getElementById('btn-sample-wav'),
  btnSeek: document.getElementById('btn-seek'),
  status: document.getElementById('status'),
  video: document.getElementById('video'),
  subCanvas: document.getElementById('sub-canvas'),
  subText: document.getElementById('sub-text'),
  audioSelect: document.getElementById('audio-select'),
  subSelect: document.getElementById('sub-select'),
  stBackend: document.getElementById('st-backend'),
  stTier: document.getElementById('st-tier'),
  stContainer: document.getElementById('st-container'),
  stDuration: document.getElementById('st-duration'),
  stSegments: document.getElementById('st-segments'),
  stCache: document.getElementById('st-cache'),
  log: document.getElementById('log')
}

const demoState = {
  status: 'idle',
  backend: null,
  tier: null,
  container: null,
  duration: 0,
  videoSegments: 0,
  audioSegments: 0,
  pcmChunks: 0,
  subCues: 0,
  lastError: null
}
globalThis.__demoState = demoState

function logLine(msg) {
  const ts = new Date().toISOString().slice(11, 23)
  el.log.textContent = `[${ts}] ${msg}\n` + el.log.textContent
}

function formatBytes(n) {
  if (!n) return '0 B'
  if (n < 1024) return `${n} B`
  if (n < 1024 * 1024) return `${(n / 1024).toFixed(1)} KB`
  return `${(n / (1024 * 1024)).toFixed(2)} MB`
}

function inferExt(name) {
  const dot = name.lastIndexOf('.')
  return dot > 0 ? name.slice(dot + 1).toLowerCase() : ''
}

class BrowserFileSource {
  constructor(file) {
    this._file = file
    this.ext = inferExt(file.name || '')
  }

  size() {
    return Promise.resolve(this._file.size)
  }

  async read(offset, length) {
    const start = Math.max(0, Math.trunc(offset))
    const end = Math.min(this._file.size, start + Math.trunc(length))
    if (start >= end) return new Uint8Array(0)
    const buf = await this._file.slice(start, end).arrayBuffer()
    return new Uint8Array(buf)
  }
}

let activeSession = null

function updateStats(player, manifest) {
  const mem = player ? player.memoryStats() : null
  el.stBackend.textContent = player ? player.backend || '—' : '—'
  el.stTier.textContent = player ? player.tier || '—' : '—'
  el.stContainer.textContent = manifest ? manifest.container || '—' : '—'
  el.stDuration.textContent =
    manifest && Number.isFinite(manifest.duration) ? `${manifest.duration.toFixed(2)}s` : '—'
  el.stSegments.textContent = `${demoState.videoSegments}v / ${demoState.audioSegments + demoState.pcmChunks}a / ${demoState.subCues}s`
  el.stCache.textContent = mem ? formatBytes(mem.cachedBytes) : '0 B'
}

function populateTrackSelectors(manifest) {
  el.audioSelect.innerHTML = ''
  el.subSelect.innerHTML = ''

  const audioTracks = (manifest.tracks || []).filter((t) => t.kind === 'audio')
  const subTracks = (manifest.tracks || []).filter((t) => t.kind === 'subtitle')

  const audioOff = new Option('Off', '-1')
  el.audioSelect.add(audioOff)
  for (const t of audioTracks) {
    const label = `#${t.stream} ${t.codec || 'audio'}${t.language ? ` (${t.language})` : ''}`
    el.audioSelect.add(new Option(label, String(t.stream)))
  }
  el.audioSelect.value =
    manifest.defaultAudio !== null && manifest.defaultAudio !== undefined
      ? String(manifest.defaultAudio)
      : audioTracks[0]
        ? String(audioTracks[0].stream)
        : '-1'
  el.audioSelect.disabled = audioTracks.length === 0

  const subOff = new Option('Off', '-1')
  el.subSelect.add(subOff)
  for (const t of subTracks) {
    const label = `#${t.stream} ${t.codec || 'sub'}${t.language ? ` (${t.language})` : ''}`
    el.subSelect.add(new Option(label, String(t.stream)))
  }
  el.subSelect.value =
    manifest.defaultSubtitle !== null && manifest.defaultSubtitle !== undefined
      ? String(manifest.defaultSubtitle)
      : subTracks[0]
        ? String(subTracks[0].stream)
        : '-1'
  el.subSelect.disabled = subTracks.length === 0
}

function appendToBuffer(sb, data) {
  return new Promise((resolve, reject) => {
    const onDone = () => {
      sb.removeEventListener('updateend', onDone)
      sb.removeEventListener('error', onErr)
      resolve()
    }
    const onErr = (ev) => {
      sb.removeEventListener('updateend', onDone)
      sb.removeEventListener('error', onErr)
      reject(ev.error || new Error('SourceBuffer append failed'))
    }
    sb.addEventListener('updateend', onDone)
    sb.addEventListener('error', onErr)
    sb.appendBuffer(data)
  })
}

async function stopActiveSession() {
  if (!activeSession) return
  const prev = activeSession
  activeSession = null
  prev.cancelled = true
  if (prev.objectUrl) URL.revokeObjectURL(prev.objectUrl)
  if (prev.audioCtx) {
    try {
      await prev.audioCtx.close()
    } catch {
      // ignore close errors
    }
  }
  if (prev.player) {
    await prev.player.destroy()
  }
  el.subText.textContent = ''
}

function schedulePcmChunk(session, seg) {
  if (!session.audioCtx) {
    const Ctor = globalThis.AudioContext || globalThis.webkitAudioContext
    if (!Ctor) return
    session.audioCtx = new Ctor({ sampleRate: seg.sampleRate || 48000 })
    session.nextAudioTime = session.audioCtx.currentTime + 0.05
  }
  const ctx = session.audioCtx
  const channels = Math.max(1, seg.channels || 2)
  const samples = Math.max(0, seg.samples || 0)
  if (samples === 0) return
  const buf = ctx.createBuffer(channels, samples, seg.sampleRate || 48000)
  const f32 = new Float32Array(seg.data.buffer, seg.data.byteOffset, seg.data.byteLength >>> 2)
  for (let ch = 0; ch < channels; ch++) {
    buf.copyToChannel(f32.subarray(ch * samples, (ch + 1) * samples), ch)
  }
  const node = ctx.createBufferSource()
  node.buffer = buf
  node.connect(ctx.destination)
  const startAt = Math.max(ctx.currentTime, session.nextAudioTime)
  node.start(startAt)
  session.nextAudioTime = startAt + buf.duration
}

function renderActiveSubtitles(session) {
  const t = el.video.currentTime || 0
  const active = session.cues.filter((c) => t >= c.pts && t <= c.pts + Math.max(0.2, c.duration))
  el.subText.textContent = active.map((c) => c.text).join('\n')
}

async function startPlayback(source, label) {
  await stopActiveSession()
  const session = {
    cancelled: false,
    player: null,
    mediaSource: null,
    objectUrl: null,
    videoSb: null,
    audioSb: null,
    audioCtx: null,
    nextAudioTime: 0,
    cues: []
  }
  activeSession = session

  demoState.status = 'loading'
  demoState.videoSegments = 0
  demoState.audioSegments = 0
  demoState.pcmChunks = 0
  demoState.subCues = 0
  demoState.lastError = null
  el.status.textContent = `Opening ${label}...`
  logLine(`Opening ${label}`)

  try {
    const player = new Player(source, { backend: 'wasm' })
    session.player = player

    const manifest = await player.open()
    if (session.cancelled) return

    demoState.backend = player.backend
    demoState.tier = player.tier
    demoState.container = manifest.container
    demoState.duration = manifest.duration || 0
    populateTrackSelectors(manifest)
    el.btnSeek.disabled = !(manifest.duration > 1)
    updateStats(player, manifest)
    logLine(
      `Opened ${manifest.container} (${player.backend}/${player.tier}), ${manifest.tracks.length} tracks, ${(manifest.duration || 0).toFixed(2)}s`
    )

    const hasVideo = (manifest.tracks || []).some((t) => t.kind === 'video')
    const canMse =
      hasVideo &&
      manifest.mseType &&
      typeof globalThis.MediaSource === 'function' &&
      globalThis.MediaSource.isTypeSupported(manifest.mseType)

    await player.configure({
      mode: canMse ? 'mse' : 'software',
      audio: Number(el.audioSelect.value),
      subtitle: Number(el.subSelect.value),
      audioMse: false
    })
    if (session.cancelled) return

    demoState.backend = player.backend
    demoState.tier = player.tier
    updateStats(player, manifest)

    if (canMse) {
      const ms = new globalThis.MediaSource()
      session.mediaSource = ms
      session.objectUrl = URL.createObjectURL(ms)
      el.video.src = session.objectUrl

      await new Promise((resolve) => ms.addEventListener('sourceopen', resolve, { once: true }))
      if (session.cancelled) return

      if (Number.isFinite(manifest.duration) && manifest.duration > 0) {
        ms.duration = manifest.duration
      }
      session.videoSb = ms.addSourceBuffer(manifest.mseType)
    }

    el.status.textContent = `Playing ${label} (${player.tier})`
    demoState.status = 'playing'

    for await (const seg of player.stream()) {
      if (session.cancelled) return

      if (seg.kind === 'mse-init' || seg.kind === 'mse-segment') {
        if (session.videoSb) {
          await appendToBuffer(session.videoSb, seg.data)
        }
        demoState.videoSegments++
        if (demoState.videoSegments === 2 && el.video.paused) {
          el.video.play().catch(() => {})
        }
      } else if (seg.kind === 'audio-planar-f32') {
        demoState.pcmChunks++
        schedulePcmChunk(session, seg)
      } else if (seg.kind === 'mse-audio-init' || seg.kind === 'mse-audio-segment') {
        demoState.audioSegments++
      } else if (seg.kind === 'sub-text' && seg.text) {
        demoState.subCues++
        session.cues.push({ pts: seg.pts, duration: seg.duration || 2, text: seg.text })
        renderActiveSubtitles(session)
      }
      updateStats(player, manifest)
    }

    if (session.mediaSource && session.mediaSource.readyState === 'open') {
      session.mediaSource.endOfStream()
    }
    demoState.status = 'eof'
    el.status.textContent = `Finished ${label} (${player.tier})`
    logLine(
      `Done: ${demoState.videoSegments} video segs, ${demoState.pcmChunks} PCM chunks, ${demoState.subCues} sub cues`
    )
  } catch (err) {
    demoState.status = 'error'
    demoState.lastError = err.message || String(err)
    el.status.textContent = `Error: ${demoState.lastError}`
    logLine(`Error: ${demoState.lastError}`)
  }
}

el.video.addEventListener('timeupdate', () => {
  if (activeSession) renderActiveSubtitles(activeSession)
})

el.btnMkv.addEventListener('click', () => {
  const { mkvBytes } = generateFixtures()
  startPlayback(new MemorySource(mkvBytes, { ext: 'mkv' }), 'sample.mkv')
})

el.btnWav.addEventListener('click', () => {
  const { wavBytes } = generateFixtures()
  startPlayback(new MemorySource(wavBytes, { ext: 'wav' }), 'sample.wav')
})

el.btnSeek.addEventListener('click', async () => {
  if (!activeSession || !activeSession.player) return
  const target = Math.min((demoState.duration || 3) - 0.5, (el.video.currentTime || 0) + 1)
  const landed = await activeSession.player.seek(Math.max(0, target))
  el.video.currentTime = landed
  logLine(`Seeked to ${landed.toFixed(2)}s`)
})

el.subSelect.addEventListener('change', () => {
  if (!activeSession || !activeSession.player) return
  const idx = Number(el.subSelect.value)
  activeSession.player.selectSubtitle(idx >= 0 ? idx : false, el.video.currentTime || 0)
  logLine(`Subtitle track -> ${idx >= 0 ? `#${idx}` : 'off'}`)
})

el.fileInput.addEventListener('change', (ev) => {
  const file = ev.target.files && ev.target.files[0]
  if (file) startPlayback(new BrowserFileSource(file), file.name)
})

el.dropzone.addEventListener('dragover', (ev) => {
  ev.preventDefault()
  el.dropzone.classList.add('dragover')
})
el.dropzone.addEventListener('dragleave', () => {
  el.dropzone.classList.remove('dragover')
})
el.dropzone.addEventListener('drop', (ev) => {
  ev.preventDefault()
  el.dropzone.classList.remove('dragover')
  const file = ev.dataTransfer && ev.dataTransfer.files && ev.dataTransfer.files[0]
  if (file) startPlayback(new BrowserFileSource(file), file.name)
})
