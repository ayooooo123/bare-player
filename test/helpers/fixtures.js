import b4a from 'b4a'
import { HOST_WOULD_BLOCK, STEP, STREAM_BLOCK_BYTES, utf8Encode } from '../../index.js'

function createBitWriter() {
  const bytes = []
  let cur = 0
  let nbits = 0

  const bit = (b) => {
    cur = (cur << 1) | (b & 1)
    nbits++
    if (nbits === 8) {
      bytes.push(cur)
      cur = 0
      nbits = 0
    }
  }

  const bits = (val, n) => {
    for (let i = n - 1; i >= 0; i--) bit((val >>> i) & 1)
  }

  const ue = (v) => {
    const code = v + 1
    const len = Math.floor(Math.log2(code))
    for (let i = 0; i < len; i++) bit(0)
    bits(code, len + 1)
  }

  const se = (v) => ue(v <= 0 ? -2 * v : 2 * v - 1)

  const finishRbsp = () => {
    bit(1)
    while (nbits > 0) bit(0)
    return Uint8Array.from(bytes)
  }

  return { bit, bits, ue, se, finishRbsp }
}

function packH264Nal(headerByte, rbsp) {
  const out = [headerByte]
  let zeros = 0
  for (const b of rbsp) {
    if (zeros === 2 && b <= 3) {
      out.push(3)
      zeros = 0
    }
    out.push(b)
    zeros = b === 0 ? zeros + 1 : 0
  }
  return Uint8Array.from(out)
}

function createH264Codec() {
  const s = createBitWriter()
  s.bits(66, 8)
  s.bits(0xc0, 8)
  s.bits(10, 8)
  s.ue(0)
  s.ue(0)
  s.ue(2)
  s.ue(0)
  s.bit(0)
  s.ue(0)
  s.ue(0)
  s.bit(1)
  s.bit(1)
  s.bit(0)
  s.bit(0)
  const sps = packH264Nal(0x67, s.finishRbsp())

  const p = createBitWriter()
  p.ue(0)
  p.ue(0)
  p.bit(0)
  p.bit(0)
  p.ue(0)
  p.ue(0)
  p.ue(0)
  p.bit(0)
  p.bits(0, 2)
  p.se(0)
  p.se(0)
  p.se(0)
  p.bit(0)
  p.bit(0)
  p.bit(0)
  const pps = packH264Nal(0x68, p.finishRbsp())

  const makeIdr = (idrPicId) => {
    const sl = createBitWriter()
    sl.ue(0)
    sl.ue(7)
    sl.ue(0)
    sl.bits(0, 4)
    sl.ue(idrPicId & 15)
    sl.bit(0)
    sl.bit(0)
    sl.se(0)
    sl.ue(3)
    sl.ue(0)
    sl.se(0)
    sl.bit(1)
    const nal = packH264Nal(0x65, sl.finishRbsp())
    return Uint8Array.from([
      (nal.length >>> 24) & 0xff,
      (nal.length >>> 16) & 0xff,
      (nal.length >>> 8) & 0xff,
      nal.length & 0xff,
      ...nal
    ])
  }

  const avcC = Uint8Array.from([
    1,
    sps[1],
    sps[2],
    sps[3],
    0xff,
    0xe1,
    (sps.length >> 8) & 0xff,
    sps.length & 0xff,
    ...sps,
    1,
    (pps.length >> 8) & 0xff,
    pps.length & 0xff,
    ...pps
  ])

  return { avcC, makeIdr }
}

function ebmlId(id) {
  const out = []
  for (let v = id; v > 0; v = Math.floor(v / 256)) out.unshift(v & 0xff)
  return Uint8Array.from(out)
}

function ebmlVint(n) {
  if (n < 0x7f) return Uint8Array.from([0x80 | n])
  if (n < 0x3fff) return Uint8Array.from([0x40 | (n >> 8), n & 0xff])
  if (n < 0x1fffff) return Uint8Array.from([0x20 | (n >> 16), (n >> 8) & 0xff, n & 0xff])
  return Uint8Array.from([0x10 | (n >>> 24), (n >>> 16) & 0xff, (n >>> 8) & 0xff, n & 0xff])
}

function ebmlUint(v) {
  if (v === 0) return Uint8Array.from([0])
  const out = []
  for (let n = v; n > 0; n = Math.floor(n / 256)) out.unshift(n & 0xff)
  return Uint8Array.from(out)
}

function f64be(v) {
  const b = new Uint8Array(8)
  new DataView(b.buffer).setFloat64(0, v, false)
  return b
}

function ebmlEl(id, body) {
  return b4a.concat([ebmlId(id), ebmlVint(body.byteLength), body])
}

function mkvSimpleBlock(trackNum, relMs, flags, payload) {
  const hdr = new Uint8Array(4)
  hdr[0] = 0x80 | trackNum
  new DataView(hdr.buffer).setInt16(1, relMs, false)
  hdr[3] = flags
  return ebmlEl(0xa3, b4a.concat([hdr, payload]))
}

function flacCrc8(bytes) {
  let c = 0
  for (const b of bytes) {
    c ^= b
    for (let i = 0; i < 8; i++) c = c & 0x80 ? ((c << 1) ^ 0x07) & 0xff : (c << 1) & 0xff
  }
  return c
}

function flacCrc16(bytes) {
  let c = 0
  for (const b of bytes) {
    c ^= b << 8
    for (let i = 0; i < 8; i++) c = c & 0x8000 ? ((c << 1) ^ 0x8005) & 0xffff : (c << 1) & 0xffff
  }
  return c
}

function createFlacCodecPrivate() {
  const si = new Uint8Array(42)
  si.set(b4a.from('fLaC'), 0)
  si[4] = 0x80
  si[7] = 34
  si[8] = 0x04
  si[9] = 0x80
  si[10] = 0x04
  si[11] = 0x80
  si[18] = 0x0b
  si[19] = 0xb8
  si[20] = 0x02
  si[21] = 0xf0
  return si
}

function createFlacFrame(frameNum, sampleVal) {
  const hdr = [0xff, 0xf8, 0x9a, 0x18, frameNum & 0x7f]
  hdr.push(flacCrc8(hdr))
  const hi = (sampleVal >> 8) & 0xff
  const lo = sampleVal & 0xff
  const body = Uint8Array.from([...hdr, 0x00, hi, lo, 0x00, hi, lo])
  const c16 = flacCrc16(body)
  return Uint8Array.from([...body, (c16 >> 8) & 0xff, c16 & 0xff])
}

function buildPcmFrame(sampleRate, channels, ms, freqHz) {
  const frames = Math.round((sampleRate * ms) / 1000)
  const buf = new Uint8Array(frames * channels * 2)
  const dv = new DataView(buf.buffer)
  for (let i = 0; i < frames; i++) {
    const sample = Math.round(Math.sin((2 * Math.PI * freqHz * i) / sampleRate) * 4000)
    for (let ch = 0; ch < channels; ch++) {
      dv.setInt16((i * channels + ch) * 2, sample, true)
    }
  }
  return buf
}

function buildMkvFixture(h264, { durationSec = 3, padBytes = 24 * 1024 } = {}) {
  const flacPrivate = createFlacCodecPrivate()
  const ebml = ebmlEl(
    0x1a45dfa3,
    b4a.concat([
      ebmlEl(0x4286, ebmlUint(1)),
      ebmlEl(0x4282, b4a.from('matroska')),
      ebmlEl(0x4287, ebmlUint(4))
    ])
  )
  const info = ebmlEl(
    0x1549a966,
    b4a.concat([ebmlEl(0x2ad7b1, ebmlUint(1_000_000)), ebmlEl(0x4489, f64be(durationSec * 1000))])
  )
  const videoTrack = ebmlEl(
    0xae,
    b4a.concat([
      ebmlEl(0xd7, ebmlUint(1)),
      ebmlEl(0x73c5, ebmlUint(1)),
      ebmlEl(0x83, ebmlUint(1)),
      ebmlEl(0x86, b4a.from('V_MPEG4/ISO/AVC')),
      ebmlEl(0x63a2, h264.avcC),
      ebmlEl(0xe0, b4a.concat([ebmlEl(0xb0, ebmlUint(16)), ebmlEl(0xba, ebmlUint(16))]))
    ])
  )
  const makeAudioTrack = (trackNum) =>
    ebmlEl(
      0xae,
      b4a.concat([
        ebmlEl(0xd7, ebmlUint(trackNum)),
        ebmlEl(0x73c5, ebmlUint(trackNum)),
        ebmlEl(0x83, ebmlUint(2)),
        ebmlEl(0x86, b4a.from('A_FLAC')),
        ebmlEl(0x63a2, flacPrivate),
        ebmlEl(
          0xe1,
          b4a.concat([
            ebmlEl(0xb5, f64be(48000)),
            ebmlEl(0x9f, ebmlUint(2)),
            ebmlEl(0x6264, ebmlUint(16))
          ])
        )
      ])
    )
  const subTrack = ebmlEl(
    0xae,
    b4a.concat([
      ebmlEl(0xd7, ebmlUint(4)),
      ebmlEl(0x73c5, ebmlUint(4)),
      ebmlEl(0x83, ebmlUint(0x11)),
      ebmlEl(0x86, b4a.from('S_TEXT/UTF8'))
    ])
  )
  const tracks = ebmlEl(
    0x1654ae6b,
    b4a.concat([videoTrack, makeAudioTrack(2), makeAudioTrack(3), subTrack])
  )

  const voidPad = padBytes > 0 ? ebmlEl(0xec, new Uint8Array(padBytes)) : null
  const idrPool = Array.from({ length: 16 }, (_, i) => h264.makeIdr(i))
  const flac400Pool = Array.from({ length: 128 }, (_, i) => createFlacFrame(i, 400))
  const flac800Pool = Array.from({ length: 128 }, (_, i) => createFlacFrame(i, 800))
  const clusters = []
  const clusterOffsets = []
  let segOffset = info.byteLength + tracks.byteLength

  for (let c = 0; c < durationSec; c++) {
    clusterOffsets.push({ timeMs: c * 1000, relPos: segOffset })
    const blocks = [ebmlEl(0xe7, ebmlUint(c * 1000))]
    for (let f = 0; f < 10; f++) {
      blocks.push(mkvSimpleBlock(1, f * 100, 0x80, idrPool[(c * 10 + f) & 15]))
      for (let a = 0; a < 4; a++) {
        const audioRelMs = f * 100 + a * 24
        const seq = (c * 40 + f * 4 + a) & 0x7f
        blocks.push(mkvSimpleBlock(2, audioRelMs, 0x80, flac400Pool[seq]))
        blocks.push(mkvSimpleBlock(3, audioRelMs, 0x80, flac800Pool[seq]))
      }
    }
    const cueText = c === 0 ? 'Hello BarePlayer' : `Cue ${c + 1}`
    const subBlock = b4a.concat([Uint8Array.from([0x84, 0, 0, 0]), b4a.from(cueText)])
    blocks.push(ebmlEl(0xa0, b4a.concat([ebmlEl(0xa1, subBlock), ebmlEl(0x9b, ebmlUint(900))])))
    const cluster = ebmlEl(0x1f43b675, b4a.concat(blocks))
    clusters.push(cluster)
    segOffset += cluster.byteLength
    if (voidPad && c < durationSec - 1) {
      clusters.push(voidPad)
      segOffset += voidPad.byteLength
    }
  }
  const cuePoints = clusterOffsets.map(({ timeMs, relPos }) =>
    ebmlEl(
      0xbb,
      b4a.concat([
        ebmlEl(0xb3, ebmlUint(timeMs)),
        ebmlEl(0xb7, b4a.concat([ebmlEl(0xf7, ebmlUint(1)), ebmlEl(0xf1, ebmlUint(relPos))]))
      ])
    )
  )
  const cues = ebmlEl(0x1c53bb6b, b4a.concat(cuePoints))
  const segment = ebmlEl(0x18538067, b4a.concat([info, tracks, ...clusters, cues]))
  const merged = b4a.concat([ebml, segment])
  return new Uint8Array(merged.buffer, merged.byteOffset, merged.byteLength)
}

function u32be(v) {
  return Uint8Array.from([(v >>> 24) & 0xff, (v >>> 16) & 0xff, (v >>> 8) & 0xff, v & 0xff])
}

function u16be(v) {
  return Uint8Array.from([(v >>> 8) & 0xff, v & 0xff])
}

function mp4Box(type, ...parts) {
  const body = b4a.concat(parts)
  return b4a.concat([u32be(8 + body.byteLength), b4a.from(type), body])
}

function mp4FullBox(type, ver, flags, ...parts) {
  return mp4Box(
    type,
    Uint8Array.from([ver, (flags >>> 16) & 0xff, (flags >>> 8) & 0xff, flags & 0xff]),
    ...parts
  )
}

function buildMp4Fixture(h264) {
  const sampleCount = 20
  const samples = []
  for (let i = 0; i < sampleCount; i++) samples.push(h264.makeIdr(i))
  const ftyp = mp4Box('ftyp', b4a.from('isom'), u32be(0x200), b4a.from('isomiso2avc1mp41'))
  const mdat = mp4Box('mdat', b4a.concat(samples))
  const mdatDataOffset = ftyp.byteLength + 8

  const identityMatrix = b4a.concat([
    u32be(0x00010000),
    new Uint8Array(12),
    u32be(0x00010000),
    new Uint8Array(12),
    u32be(0x40000000)
  ])
  const mvhd = mp4FullBox(
    'mvhd',
    0,
    0,
    u32be(0),
    u32be(0),
    u32be(1000),
    u32be(2000),
    u32be(0x00010000),
    u16be(0x0100),
    new Uint8Array(10),
    identityMatrix,
    new Uint8Array(24),
    u32be(2)
  )
  const tkhd = mp4FullBox(
    'tkhd',
    0,
    3,
    u32be(0),
    u32be(0),
    u32be(1),
    u32be(0),
    u32be(2000),
    new Uint8Array(8),
    u16be(0),
    u16be(0),
    u16be(0),
    u16be(0),
    identityMatrix,
    u32be(16 << 16),
    u32be(16 << 16)
  )
  const mdhd = mp4FullBox(
    'mdhd',
    0,
    0,
    u32be(0),
    u32be(0),
    u32be(1000),
    u32be(2000),
    u16be(0x55c4),
    u16be(0)
  )
  const hdlr = mp4FullBox(
    'hdlr',
    0,
    0,
    u32be(0),
    b4a.from('vide'),
    new Uint8Array(12),
    b4a.from('VideoHandler\0')
  )
  const vmhd = mp4FullBox('vmhd', 0, 1, new Uint8Array(8))
  const dinf = mp4Box('dinf', mp4FullBox('dref', 0, 0, u32be(1), mp4FullBox('url ', 0, 1)))
  const avc1 = mp4Box(
    'avc1',
    new Uint8Array(6),
    u16be(1),
    new Uint8Array(16),
    u16be(16),
    u16be(16),
    u32be(0x00480000),
    u32be(0x00480000),
    u32be(0),
    u16be(1),
    new Uint8Array(32),
    u16be(0x0018),
    u16be(0xffff),
    mp4Box('avcC', h264.avcC)
  )
  const stsd = mp4FullBox('stsd', 0, 0, u32be(1), avc1)
  const stts = mp4FullBox('stts', 0, 0, u32be(1), u32be(sampleCount), u32be(100))
  const stsc = mp4FullBox('stsc', 0, 0, u32be(1), u32be(1), u32be(sampleCount), u32be(1))
  const stsz = mp4FullBox(
    'stsz',
    0,
    0,
    u32be(0),
    u32be(sampleCount),
    ...samples.map((s) => u32be(s.byteLength))
  )
  const stco = mp4FullBox('stco', 0, 0, u32be(1), u32be(mdatDataOffset))
  const stss = mp4FullBox('stss', 0, 0, u32be(sampleCount), ...samples.map((_, i) => u32be(i + 1)))
  const stbl = mp4Box('stbl', stsd, stts, stss, stsc, stsz, stco)
  const moov = mp4Box(
    'moov',
    mvhd,
    mp4Box('trak', tkhd, mp4Box('mdia', mdhd, hdlr, mp4Box('minf', vmhd, dinf, stbl)))
  )
  const merged = b4a.concat([ftyp, mdat, moov])
  return new Uint8Array(merged.buffer, merged.byteOffset, merged.byteLength)
}

function buildWavFixture() {
  const sampleRate = 16000
  const channels = 2
  const pcm = buildPcmFrame(sampleRate, channels, 1000, 440)
  const out = new Uint8Array(44 + pcm.byteLength)
  const dv = new DataView(out.buffer)
  out.set(b4a.from('RIFF'), 0)
  dv.setUint32(4, 36 + pcm.byteLength, true)
  out.set(b4a.from('WAVEfmt '), 8)
  dv.setUint32(16, 16, true)
  dv.setUint16(20, 1, true)
  dv.setUint16(22, channels, true)
  dv.setUint32(24, sampleRate, true)
  dv.setUint32(28, sampleRate * channels * 2, true)
  dv.setUint16(32, channels * 2, true)
  dv.setUint16(34, 16, true)
  out.set(b4a.from('data'), 36)
  dv.setUint32(40, pcm.byteLength, true)
  out.set(pcm, 44)
  return out
}

export function generateFixtures() {
  const h264 = createH264Codec()
  return {
    mkvBytes: buildMkvFixture(h264),
    mp4Bytes: buildMp4Fixture(h264),
    wavBytes: buildWavFixture()
  }
}

export function createBenchmarkMkv(durationSec = 60) {
  return buildMkvFixture(createH264Codec(), { durationSec, padBytes: 0 })
}

export function hasFourCC(u8, fourcc) {
  if (!u8 || u8.byteLength < 8) return false
  const needle = utf8Encode(fourcc)
  for (let i = 0; i <= u8.byteLength - 4; i++) {
    if (
      u8[i] === needle[0] &&
      u8[i + 1] === needle[1] &&
      u8[i + 2] === needle[2] &&
      u8[i + 3] === needle[3]
    ) {
      return true
    }
  }
  return false
}

export function createNeedBytesMockInstance(streamBytes, imports) {
  const mem = new WebAssembly.Memory({ initial: 16 })
  let allocCursor = 4096
  const slotPtr = 1024
  let jsonPtr = 0
  let jsonLen = 0
  let missOff = 0
  let missLen = 0
  let openCalls = 0
  let seekCalls = 0
  let stepCalls = 0
  let emitted = false
  let curPts = 0
  const cachedBlocks = new Map()
  const staged = new Map()

  const writeJson = (obj) => {
    const enc = utf8Encode(JSON.stringify(obj))
    const p = allocCursor
    allocCursor += (enc.byteLength + 15) & ~15
    new Uint8Array(mem.buffer, p, enc.byteLength).set(enc)
    jsonPtr = p
    jsonLen = enc.byteLength
    return enc.byteLength
  }

  const hasRange = (off, len) => {
    const firstBlk = Math.floor(off / STREAM_BLOCK_BYTES)
    const lastBlk = Math.floor((off + len - 1) / STREAM_BLOCK_BYTES)
    for (let b = firstBlk; b <= lastBlk; b++) {
      if (!cachedBlocks.has(b)) return false
    }
    return true
  }

  const exports = {
    memory: mem,
    pt_alloc(len) {
      const p = allocCursor
      const next = p + ((len + 15) & ~15)
      if (next > mem.buffer.byteLength) {
        const needPages = Math.ceil((next - mem.buffer.byteLength) / 65536)
        mem.grow(needPages)
      }
      allocCursor = next
      return p
    },
    pt_free() {},
    pt_json_ptr: () => jsonPtr,
    pt_json_len: () => jsonLen,
    pt_step_slot_ptr: () => slotPtr,
    pt_abi_json() {
      return writeJson({ tier: 'lite', step: { needBytes: STEP.NEED_BYTES } })
    },
    pt_cache_clear_all() {
      cachedBlocks.clear()
      staged.clear()
    },
    pt_cache_set_stream_len() {},
    pt_cache_put_head(ptr, len) {
      cachedBlocks.set(0, new Uint8Array(mem.buffer, ptr, len).slice())
    },
    pt_cache_put_tail() {},
    pt_cache_set_partial() {},
    pt_cache_set_inflight() {},
    pt_cache_alloc_block(idx, len) {
      const p = exports.pt_alloc(len)
      staged.set(idx, { ptr: p, len })
      return p
    },
    pt_cache_commit_block(idx, len) {
      const s = staged.get(idx)
      if (s) {
        cachedBlocks.set(idx, new Uint8Array(mem.buffer, s.ptr, len).slice())
        staged.delete(idx)
      }
      return -1
    },
    pt_cache_block_state(idx) {
      const b = cachedBlocks.get(idx)
      return b ? 0x8000_0000 | b.byteLength : 0
    },
    pt_cache_block_count: () => cachedBlocks.size,
    pt_cache_seek_offset: () => -1n,
    pt_cache_last_posted_block: () => 0,
    pt_cache_take_read_req: () => 0,
    pt_cache_miss_offset: () => BigInt(missOff),
    pt_cache_miss_len: () => missLen,
    pt_open() {
      openCalls++
      const wantOff = STREAM_BLOCK_BYTES
      const wantLen = 1024
      if (!hasRange(wantOff, wantLen)) {
        const hostRc = imports.env.host_read_at(BigInt(wantOff), 2048, wantLen)
        if (hostRc === HOST_WOULD_BLOCK) {
          missOff = wantOff
          missLen = wantLen
          return STEP.NEED_BYTES
        }
      }
      writeJson({
        tier: 'lite',
        container: 'matroska',
        duration: 10,
        width: 16,
        height: 16,
        mseType: 'video/mp4; codecs="avc1.42c00a"',
        tracks: [{ stream: 0, kind: 'video', codec: 'h264' }],
        defaultVideo: 0,
        defaultAudio: null,
        defaultSubtitle: null
      })
      return 0
    },
    pt_set_audio_mse() {},
    pt_configure: () => 0,
    pt_seek_hint: () => 0,
    pt_seek_ex(target) {
      seekCalls++
      const wantOff = 2 * STREAM_BLOCK_BYTES
      const wantLen = 512
      if (!hasRange(wantOff, wantLen)) {
        const hostRc = imports.env.host_read_at(BigInt(wantOff), 2048, wantLen)
        if (hostRc === HOST_WOULD_BLOCK) {
          missOff = wantOff
          missLen = wantLen
          return STEP.NEED_BYTES
        }
      }
      curPts = target
      emitted = false
      return 0
    },
    pt_out_pts: () => curPts,
    pt_step_fast() {
      stepCalls++
      const wantOff = 3 * STREAM_BLOCK_BYTES
      const wantLen = 256
      if (!hasRange(wantOff, wantLen)) {
        const hostRc = imports.env.host_read_at(BigInt(wantOff), 2048, wantLen)
        if (hostRc === HOST_WOULD_BLOCK) {
          missOff = wantOff
          missLen = wantLen
          return STEP.NEED_BYTES
        }
      }
      if (emitted) return STEP.EOF
      emitted = true
      const payload = streamBytes.subarray(wantOff, wantOff + 16)
      const dataPtr = exports.pt_alloc(payload.byteLength)
      new Uint8Array(mem.buffer, dataPtr, payload.byteLength).set(payload)
      const dv = new DataView(mem.buffer, slotPtr, 88)
      dv.setFloat64(0, curPts, true)
      dv.setFloat64(8, curPts + 1.0, true)
      dv.setFloat64(16, 0, true)
      dv.setUint32(32, dataPtr, true)
      dv.setUint32(36, payload.byteLength, true)
      dv.setUint32(40, Math.round(curPts * 1000), true)
      dv.setUint32(72, 0, true)
      dv.setUint32(76, 0, true)
      return STEP.MSE_SEGMENT
    },
    pt_close() {}
  }

  return {
    exports,
    counts: () => ({ openCalls, seekCalls, stepCalls })
  }
}
