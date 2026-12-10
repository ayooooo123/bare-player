import Corestore from 'corestore'
import Hyperblobs from 'hyperblobs'
import fs from '#fs'
import os from '#os'
import path from '#path'
import { HyperblobSource, Player } from '../../index.js'
import { generateFixtures } from '../../test/helpers/fixtures.js'

const argv =
  typeof globalThis.Bare === 'object' && globalThis.Bare && Array.isArray(globalThis.Bare.argv)
    ? globalThis.Bare.argv
    : typeof globalThis.process === 'object' &&
        globalThis.process &&
        Array.isArray(globalThis.process.argv)
      ? globalThis.process.argv
      : []
const inputPath = argv[2] || null

const tmpDir = path.join(
  os.tmpdir(),
  `bare-player-p2p-${Date.now()}-${Math.random().toString(16).slice(2)}`
)
fs.mkdirSync(tmpDir, { recursive: true })

const store = new Corestore(tmpDir)
try {
  await store.ready()
  const core = store.get({ name: 'media-demo' })
  await core.ready()
  const blobs = new Hyperblobs(core)

  const mediaBytes = inputPath ? fs.readFileSync(inputPath) : generateFixtures().mkvBytes
  const ext = inputPath ? path.extname(inputPath).replace(/^\./, '').toLowerCase() || 'mkv' : 'mkv'
  const blobId = await blobs.put(mediaBytes)

  console.log(
    `Stored ${mediaBytes.byteLength} bytes in Hyperblobs (ext=${ext}, blocks=${blobId.blockLength})`
  )

  const source = new HyperblobSource(core, blobId, { ext })
  const player = new Player(source, { ownSource: true })

  try {
    const manifest = await player.open()
    console.log(
      `Opened: container=${manifest.container} backend=${player.backend} tier=${player.tier} duration=${(manifest.duration || 0).toFixed(2)}s tracks=${manifest.tracks.length}`
    )
    for (const track of manifest.tracks) {
      console.log(`  track #${track.stream}: ${track.kind} ${track.codec || ''}`)
    }

    const firstSub = (manifest.tracks || []).find((t) => t.kind === 'subtitle')
    await player.configure({
      mode: manifest.mseType ? 'mse' : 'software',
      subtitle: firstSub ? firstSub.stream : false
    })

    let videoInit = 0
    let videoSegs = 0
    let audioChunks = 0
    let subCues = 0
    let totalBytes = 0

    for await (const seg of player.stream()) {
      totalBytes += seg.data ? seg.data.byteLength : 0
      if (seg.kind === 'mse-init') videoInit++
      else if (seg.kind === 'mse-segment') videoSegs++
      else if (seg.kind === 'audio-planar-f32' || seg.kind === 'mse-audio-segment') audioChunks++
      else if (seg.kind === 'sub-text' || seg.kind === 'sub-bitmap') subCues++
    }

    const seekTarget = Math.min(1.0, Math.max(0, (manifest.duration || 1) / 2))
    const landed = await player.seek(seekTarget)
    const afterSeek = await player.nextSegment()
    const stats = player.memoryStats()

    console.log(
      `Streamed: ${videoInit} init, ${videoSegs} video segs, ${audioChunks} audio chunks, ${subCues} sub cues (${totalBytes} output bytes)`
    )
    console.log(
      `Seeked to ${seekTarget.toFixed(2)}s -> landed=${landed.toFixed(2)}s, next=${afterSeek ? afterSeek.kind : 'eof'}`
    )
    console.log(
      `Stats: backend=${stats.backend} tier=${stats.tier} asyncReads=${stats.asyncReads} syncReads=${stats.syncReads} cachedBytes=${stats.cachedBytes}`
    )
  } finally {
    await player.destroy()
  }
} finally {
  await store.close()
  fs.rmSync(tmpDir, { recursive: true, force: true })
}
