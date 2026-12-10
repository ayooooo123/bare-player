import { STEP_SLOT_BYTES, STREAM_BLOCK_BYTES } from './constants.js'

function toU8(data) {
  if (data instanceof Uint8Array) return data
  if (ArrayBuffer.isView(data)) {
    return new Uint8Array(data.buffer, data.byteOffset, data.byteLength)
  }
  if (data instanceof ArrayBuffer) return new Uint8Array(data)
  return new Uint8Array(0)
}

export class NativeAbi {
  constructor(addon, hostHooks = {}) {
    if (!addon || typeof addon.createInstance !== 'function') {
      throw new TypeError('NativeAbi requires a loaded native bare-player addon')
    }
    this._addon = addon
    this._hostLen = typeof hostHooks.hostStreamLen === 'function' ? hostHooks.hostStreamLen : () => 0
    this._hostRead = typeof hostHooks.hostReadAt === 'function' ? hostHooks.hostReadAt : () => -1
    this._handle = addon.createInstance(this._hostLen, this._hostRead)
    this._slotU8 = new Uint8Array(STEP_SLOT_BYTES)
    this._slotView = new DataView(this._slotU8.buffer, this._slotU8.byteOffset, STEP_SLOT_BYTES)
    this._cachedBlocks = new Set()
    this._headBytes = 0
    this._tailBytes = 0
    this._partialBytes = 0
    this._prewarmBytes = 0
    this.backend = 'native'
    this.info = this.readAbiJson()
    this.tier = (this.info && this.info.tier) || 'lite'
  }

  get handle() {
    return this._handle
  }

  memoryBytes() {
    return 0
  }

  copyOut(_ptr, len) {
    const n = len >>> 0
    if (n === 0 || !this._handle) return new Uint8Array(0)
    return this._addon.copyOut(this._handle)
  }

  readJson() {
    if (!this._handle) return null
    const text = this._addon.readJson(this._handle)
    return text ? JSON.parse(text) : null
  }

  readAbiJson() {
    if (!this._handle) return null
    const text = this._addon.abiJson(this._handle)
    return text ? JSON.parse(text) : null
  }

  readStepSlot() {
    const dv = this._slotView
    if (!dv) return null
    return {
      pts: dv.getFloat64(0, true),
      dur: dv.getFloat64(8, true),
      maxEvictCap: dv.getFloat64(16, true),
      reservedF64: dv.getFloat64(24, true),
      ptr: dv.getUint32(32, true),
      len: dv.getUint32(36, true),
      w: dv.getUint32(40, true),
      h: dv.getUint32(44, true),
      x: dv.getInt32(48, true),
      y: dv.getInt32(52, true),
      cw: dv.getUint32(56, true),
      ch: dv.getUint32(60, true),
      rate: dv.getUint32(64, true),
      samples: dv.getUint32(68, true),
      readReq: dv.getUint32(72, true),
      yieldFlags: dv.getUint32(76, true),
      bufferedAhead: dv.getUint32(80, true),
      reservedU32: dv.getUint32(84, true)
    }
  }

  open(extHint = '') {
    const rc = this._addon.open(this._handle, extHint ? String(extHint) : '')
    return { rc, payload: this.readJson() }
  }

  configure(videoStream, audioStream, subStream, modeCode) {
    const rc = this._addon.configure(
      this._handle,
      videoStream | 0,
      audioStream | 0,
      subStream | 0,
      modeCode | 0
    )
    return { rc, payload: rc < 0 ? this.readJson() : null }
  }

  setAudioMse(enabled) {
    this._addon.setAudioMse(this._handle, Boolean(enabled))
  }

  setSubStream(subStream, curSecs = 0) {
    const rc = this._addon.setSubStream(this._handle, subStream | 0, curSecs)
    return { rc, payload: rc < 0 ? this.readJson() : null }
  }

  prepareMkvCues() {
    return this._addon.prepareMkvCues(this._handle)
  }

  injectMkvCue(timeSecs, clusterOff) {
    return this._addon.injectMkvCue(this._handle, timeSecs, Number(clusterOff))
  }

  seekHint(targetSecs) {
    const hit = this._addon.seekHint(this._handle, targetSecs)
    if (hit !== 1) return null
    return {
      timeSecs: this.outPts(),
      clusterOffset: Math.trunc(this.outDur()),
      relPos: this.outW()
    }
  }

  seekEx(targetSecs, snapKeyframe = false, emitInit = true) {
    const rc = this._addon.seekEx(
      this._handle,
      targetSecs,
      Boolean(snapKeyframe),
      Boolean(emitInit)
    )
    return {
      rc,
      pts: this.outPts(),
      payload: rc < 0 ? this.readJson() : null
    }
  }

  seekClusterOff(opts) {
    const {
      targetSecs,
      clusterOffset,
      cueTimeSecs,
      snapKeyframe = true,
      emitInit = true
    } = opts
    const rc = this._addon.seekClusterOff(
      this._handle,
      targetSecs,
      Number(clusterOffset),
      cueTimeSecs,
      Boolean(snapKeyframe),
      Boolean(emitInit)
    )
    return {
      rc,
      pts: this.outPts(),
      payload: rc < 0 ? this.readJson() : null
    }
  }

  setClock(clockSecs) {
    this._addon.setClock(this._handle, clockSecs)
  }

  setHidden(hidden) {
    this._addon.setHidden(this._handle, Boolean(hidden))
  }

  setMediaBps(bps) {
    this._addon.setMediaBps(this._handle, bps)
  }

  setNetBps(bps) {
    this._addon.setNetBps(this._handle, bps)
  }

  step() {
    const code = this._addon.step(this._handle)
    this._addon.readStepSlot(this._handle, this._slotU8)
    return code
  }

  stepFast(opts) {
    const {
      nowWallMs = Date.now(),
      clockPlaying = false,
      streamingMode = true,
      pageHidden = false,
      streamLen = 0,
      nowPerfMs = nowWallMs,
      wcSpanSec = 0,
      wcInFlight = 0
    } = opts || {}
    return this._addon.stepFast(
      this._handle,
      nowWallMs,
      Boolean(clockPlaying),
      Boolean(streamingMode),
      Boolean(pageHidden),
      Number(streamLen),
      nowPerfMs,
      wcSpanSec,
      wcInFlight >>> 0,
      this._slotU8
    )
  }

  outPtr() {
    return 0
  }

  outLen() {
    return this._addon.outLen(this._handle) >>> 0
  }

  outPts() {
    return this._addon.outPts(this._handle)
  }

  outDur() {
    return this._addon.outDur(this._handle)
  }

  outW() {
    return this._addon.outW(this._handle) >>> 0
  }

  outH() {
    return this._addon.outH(this._handle) >>> 0
  }

  outX() {
    return this._addon.outX(this._handle) | 0
  }

  outY() {
    return this._addon.outY(this._handle) | 0
  }

  outCw() {
    return this._addon.outCw(this._handle) >>> 0
  }

  outCh() {
    return this._addon.outCh(this._handle) >>> 0
  }

  outRate() {
    return this._addon.outRate(this._handle) >>> 0
  }

  outSamples() {
    return this._addon.outSamples(this._handle) >>> 0
  }

  close() {
    if (this._handle) this._addon.close(this._handle)
  }

  clearAll() {
    if (this._handle) this._addon.cacheClearAll(this._handle)
    this._cachedBlocks.clear()
    this._headBytes = 0
    this._tailBytes = 0
    this._partialBytes = 0
    this._prewarmBytes = 0
  }

  resetStream() {
    if (this._handle) this._addon.cacheResetStream(this._handle)
  }

  setStreamLen(streamLen) {
    if (this._handle) this._addon.cacheSetStreamLen(this._handle, Number(streamLen))
  }

  setHead(bytes) {
    const u8 = toU8(bytes)
    if (u8.byteLength === 0) return
    this._addon.cachePutHead(this._handle, u8)
    this._headBytes = Math.min(u8.byteLength, STREAM_BLOCK_BYTES)
    this._cachedBlocks.add(0)
  }

  setTail(start, bytes) {
    const u8 = toU8(bytes)
    if (u8.byteLength === 0) return
    this._addon.cachePutTail(this._handle, Number(start), u8)
    this._tailBytes = u8.byteLength
  }

  setPartial(start, bytes) {
    const u8 = toU8(bytes)
    if (u8.byteLength === 0) return
    this._addon.cacheSetPartial(this._handle, Number(start), u8)
    this._partialBytes = u8.byteLength
  }

  appendPartial(start, bytes) {
    const u8 = toU8(bytes)
    if (u8.byteLength === 0) return
    this._addon.cacheAppendPartial(this._handle, Number(start), u8)
    this._partialBytes += u8.byteLength
  }

  setPrewarm(start, bytes) {
    const u8 = toU8(bytes)
    if (u8.byteLength === 0) {
      this.clearPrewarm()
      return
    }
    this._addon.cacheSetPrewarm(this._handle, Number(start), u8)
    this._prewarmBytes = u8.byteLength
  }

  clearPrewarm() {
    this._addon.cacheClearPrewarm(this._handle)
    this._prewarmBytes = 0
  }

  promotePrewarm() {
    const promoted = this._addon.cachePromotePrewarm(this._handle) !== 0
    if (promoted) {
      this._partialBytes = this._prewarmBytes
      this._prewarmBytes = 0
    }
    return promoted
  }

  putBlock(idx, bytes) {
    const u8 = toU8(bytes)
    if (u8.byteLength === 0) return -1
    const blockIdx = idx >>> 0
    const evicted = this._addon.cachePutBlock(this._handle, blockIdx, u8)
    this._cachedBlocks.add(blockIdx)
    if (evicted >= 0) this._cachedBlocks.delete(evicted)
    return evicted
  }

  putChunk(idx, writeOff, bytes, complete = false) {
    const u8 = toU8(bytes)
    if (u8.byteLength === 0) return -1
    const blockIdx = idx >>> 0
    const evicted = this._addon.cachePutChunk(
      this._handle,
      blockIdx,
      writeOff >>> 0,
      u8,
      Boolean(complete)
    )
    this._cachedBlocks.add(blockIdx)
    if (evicted >= 0) this._cachedBlocks.delete(evicted)
    return evicted
  }

  blockState(idx) {
    const raw = this._addon.cacheBlockState(this._handle, idx >>> 0) >>> 0
    return {
      raw,
      complete: (raw & 0x8000_0000) !== 0,
      validLen: raw & 0x7fff_ffff
    }
  }

  blockCount() {
    return this._handle ? this._addon.cacheBlockCount(this._handle) >>> 0 : 0
  }

  cacheBytes() {
    return this._handle ? this._addon.cacheBytes(this._handle) >>> 0 : 0
  }

  setInflight(idx, active) {
    this._addon.cacheSetInflight(this._handle, idx >>> 0, Boolean(active))
  }

  clearInflight() {
    this._addon.cacheClearInflight(this._handle)
  }

  takeReadReq() {
    return this._addon.cacheTakeReadReq(this._handle) >>> 0
  }

  seekOffset() {
    return Number(this._addon.cacheSeekOffset(this._handle))
  }

  lastPostedBlock() {
    return this._addon.cacheLastPostedBlock(this._handle) | 0
  }

  shouldYield(streamingMode, pageHidden, streamLen, nowMs) {
    return (
      this._addon.cacheShouldYield(
        this._handle,
        Boolean(streamingMode),
        Boolean(pageHidden),
        Number(streamLen),
        nowMs
      ) >>> 0
    )
  }

  cacheMissOffset() {
    return Number(this._addon.cacheMissOffset(this._handle))
  }

  cacheMissLen() {
    return this._addon.cacheMissLen(this._handle) >>> 0
  }

  dispose() {
    this._cachedBlocks.clear()
    if (this._handle && this._addon) {
      this._addon.disposeInstance(this._handle)
    }
    this._handle = null
    this._addon = null
    this._slotView = null
    this._slotU8 = null
    this._hostLen = null
    this._hostRead = null
  }
}
