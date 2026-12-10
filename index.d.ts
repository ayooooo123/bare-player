export type BackendMode = 'auto' | 'native' | 'wasm'
export type EngineTier = 'lite' | 'full'
export type OutputMode = 'software' | 'mse' | 'webcodecs'

export interface AbortSignalLike {
  readonly aborted: boolean
  readonly reason?: unknown
  onabort: ((event: { type: string; target: AbortSignalLike }) => void) | null
  throwIfAborted(): void
  addEventListener(
    type: string,
    listener: (event: { type: string; target: AbortSignalLike }) => void,
    opts?: { once?: boolean }
  ): void
  removeEventListener(
    type: string,
    listener: (event: { type: string; target: AbortSignalLike }) => void
  ): void
}

export interface AbortControllerLike {
  readonly signal: AbortSignalLike
  abort(reason?: unknown): void
}

export interface MediaSource {
  ext?: string
  size(opts?: { signal?: AbortSignalLike }): Promise<number>
  read(offset: number, length: number, opts?: { signal?: AbortSignalLike }): Promise<Uint8Array>
  readSync?(offset: number, dst: Uint8Array): number
  createReadStream?(
    offset?: number,
    end?: number,
    opts?: { signal?: AbortSignalLike }
  ): AsyncIterable<Uint8Array>
  close?(): Promise<void> | void
}

export interface TrackInfo {
  stream: number
  kind: 'video' | 'audio' | 'subtitle' | string
  codec?: string
  language?: string | null
  title?: string | null
  width?: number | null
  height?: number | null
  sampleRate?: number | null
  channels?: number | null
  [key: string]: unknown
}

export interface MediaManifest {
  container: string
  duration: number
  mseType?: string | null
  defaultVideo?: number | null
  defaultAudio?: number | null
  defaultSubtitle?: number | null
  tracks: TrackInfo[]
  [key: string]: unknown
}

export interface PlayerOptions {
  backend?: BackendMode
  tier?: EngineTier
  autoUpgrade?: boolean
  ext?: string
  ownSource?: boolean
  streaming?: boolean
  headProbeBytes?: number
  tailProbeBytes?: number
  maxWouldBlockRetries?: number
  nativePath?: string | URL
  nativeAddon?: Record<string, unknown>
  wasmPath?: string | URL
  wasmUrl?: string | URL
  wasmBytes?: Uint8Array | ArrayBuffer
  wasmModule?: WebAssembly.Module
  wasmFullPath?: string | URL
  wasmFullUrl?: string | URL
  wasmFullBytes?: Uint8Array | ArrayBuffer
  wasmFullModule?: WebAssembly.Module
  lite?: CompileOptions
  full?: CompileOptions
  noCache?: boolean
  instantiate?: (
    tier: EngineTier,
    imports: WebAssembly.Imports
  ) => Promise<WebAssembly.Instance | WebAssembly.WebAssemblyInstantiatedSource>
}

export interface ConfigureOptions {
  video?: number | false | null
  audio?: number | false | null
  subtitle?: number | false | null
  mode?: OutputMode | number
  audioMse?: boolean
  signal?: AbortSignalLike
}

export interface ConfigureResult {
  tier: EngineTier
  video: number
  audio: number
  subtitle: number
  mode: OutputMode | number
  modeCode: number
  audioMse: boolean
}

export interface SeekOptions {
  snapKeyframe?: boolean
  emitInit?: boolean
  signal?: AbortSignalLike
}

export interface SelectAudioOptions extends SeekOptions {
  timeSec?: number
}

export interface SelectAudioResult {
  tier: EngineTier
  audio: number
  timeSec: number
}

export interface StepSegment {
  code: number
  kind: string
  pts: number
  duration: number
  data: Uint8Array
  width?: number
  height?: number
  sampleRate?: number
  channels?: number
  samples?: number
  keyframe?: boolean
  codec?: string
  text?: string
  [key: string]: unknown
}

export interface MemoryStats {
  backend: 'native' | 'wasm' | null
  tier: EngineTier
  wasmLinearBytes: number
  cachedBlocks: number
  cachedBytes: number
  bytesRead: number
  syncReads: number
  asyncReads: number
  wouldBlockRetries: number
}

export interface CompileOptions {
  tier?: EngineTier
  wasmModule?: WebAssembly.Module
  wasmBytes?: Uint8Array | ArrayBuffer
  wasmPath?: string | URL
  wasmUrl?: string | URL
  noCache?: boolean
}

export interface LoadNativeAddonOptions {
  tier?: EngineTier
  nativePath?: string | URL
  nativeAddon?: Record<string, unknown>
  noCache?: boolean
}

export class PlayerError extends Error {
  readonly code: string
  readonly name: 'PlayerError'
  constructor(msg: string, code: string, fn?: (...args: unknown[]) => unknown)
  static NEEDS_FULL(msg?: string): PlayerError
  static DESTROYED(msg?: string): PlayerError
  static NOT_OPEN(msg?: string): PlayerError
  static NOT_CONFIGURED(msg?: string): PlayerError
  static EMPTY_SOURCE(msg?: string): PlayerError
  static ENGINE(msg: string): PlayerError
  static MAX_RETRIES(msg?: string): PlayerError
  static MAX_STEPS(msg?: string): PlayerError
  static UNSUPPORTED(msg?: string): PlayerError
}

export class Player {
  readonly manifest: MediaManifest | null
  readonly tier: EngineTier
  readonly backend: 'native' | 'wasm' | null
  readonly destroyed: boolean

  constructor(source: MediaSource, opts?: PlayerOptions)
  open(opts?: { signal?: AbortSignalLike }): Promise<MediaManifest>
  configure(opts?: ConfigureOptions): Promise<ConfigureResult>
  nextSegment(opts?: { signal?: AbortSignalLike }): Promise<StepSegment | null>
  stream(opts?: { signal?: AbortSignalLike }): AsyncGenerator<StepSegment, void, void>
  seek(timeSec: number, opts?: SeekOptions): Promise<number>
  selectSubtitle(streamIndex: number | false | null, currentTimeSec?: number): number
  selectAudio(
    streamIndex: number | false | null,
    opts?: SelectAudioOptions
  ): Promise<SelectAudioResult>
  setMediaBps(bps: number): void
  setNetBps(bps: number): void
  memoryStats(): MemoryStats
  destroy(): Promise<void>
}

export { Player as WasmMediaPlayer }

export function createPlayer(source: MediaSource, opts?: PlayerOptions): Player

export class MemorySource implements MediaSource {
  ext: string
  constructor(
    bytes: Uint8Array | ArrayBufferView | ArrayBuffer,
    opts?: { ext?: string; chunkSize?: number }
  )
  size(): Promise<number>
  readSync(offset: number, dst: Uint8Array): number
  read(offset: number, length: number, opts?: { signal?: AbortSignalLike }): Promise<Uint8Array>
  createReadStream(
    offset?: number,
    end?: number,
    opts?: { signal?: AbortSignalLike }
  ): AsyncGenerator<Uint8Array, void, void>
  close(): Promise<void>
}

export class FileSource implements MediaSource {
  readonly path: string
  ext: string
  constructor(filePath: string, opts?: { ext?: string; chunkSize?: number })
  size(): Promise<number>
  readSync(offset: number, dst: Uint8Array): number
  read(offset: number, length: number, opts?: { signal?: AbortSignalLike }): Promise<Uint8Array>
  createReadStream(
    offset?: number,
    end?: number,
    opts?: { signal?: AbortSignalLike }
  ): AsyncGenerator<Uint8Array, void, void>
  close(): Promise<void>
}

export class HyperblobSource implements MediaSource {
  ext: string
  constructor(coreOrBlobs: unknown, blob?: unknown, opts?: { ext?: string; chunkSize?: number })
  size(): Promise<number>
  read(offset: number, length: number, opts?: { signal?: AbortSignalLike }): Promise<Uint8Array>
  createReadStream(
    offset?: number,
    end?: number,
    opts?: { signal?: AbortSignalLike }
  ): AsyncGenerator<Uint8Array, void, void>
  close(): Promise<void>
}

export class HttpRangeSource implements MediaSource {
  ext: string
  constructor(
    url: string | URL,
    opts?: {
      ext?: string
      headers?: Record<string, string>
      timeoutMs?: number
      chunkSize?: number
    }
  )
  size(opts?: { signal?: AbortSignalLike }): Promise<number>
  read(offset: number, length: number, opts?: { signal?: AbortSignalLike }): Promise<Uint8Array>
  createReadStream(
    offset?: number,
    end?: number,
    opts?: { signal?: AbortSignalLike }
  ): AsyncGenerator<Uint8Array, void, void>
  close(): Promise<void>
}

export class NativeAbi {
  readonly tier: EngineTier
  readonly info: Record<string, unknown> | null
  constructor(
    addon: Record<string, unknown>,
    callbacks?: {
      hostStreamLen?: () => number
      hostReadAt?: (offset: number, length: number) => Uint8Array | number | null
    }
  )
  dispose(): void
  [key: string]: unknown
}

export class WasmAbi {
  readonly tier: EngineTier
  readonly info: Record<string, unknown> | null
  constructor(instance: WebAssembly.Instance | WebAssembly.WebAssemblyInstantiatedSource)
  dispose(): void
  [key: string]: unknown
}

export const STREAM_BLOCK_BYTES: number
export const STEP_SLOT_BYTES: number
export const HOST_WOULD_BLOCK: number
export const STEP_NEED_BYTES: number
export const STEP_NEEDS_FULL: number
export const STEP_ERROR: number
export const STEP_EOF: number
export const STEP_DONE: number
export const STEP_MSE_INIT: number
export const STEP_MSE_SEGMENT: number
export const STEP_VIDEO_RGBA: number
export const STEP_AUDIO_PLANAR_F32: number
export const STEP_SUB_TEXT: number
export const STEP_SUB_BITMAP: number
export const STEP_VIDEO_YUV420: number
export const STEP_VIDEO_PACKET: number
export const STEP_YIELD: number
export const STEP_YIELD_BLOCK: number
export const STEP_MSE_AUDIO_INIT: number
export const STEP_MSE_AUDIO_SEGMENT: number
export const MODE_SOFTWARE: number
export const MODE_MSE: number
export const MODE_WEBCODECS: number

export const STEP: Readonly<Record<string, number>>
export const MODE: Readonly<Record<string, number>>
export const MODE_BY_NAME: Readonly<Record<OutputMode, number>>
export const KIND_BY_STEP: Readonly<Record<number, string>>

export function decodeSegment(
  code: number,
  slot: Record<string, number>,
  abi: WasmAbi | NativeAbi
): StepSegment | null
export function loadNativeAddon(opts?: LoadNativeAddonOptions): Record<string, unknown> | null
export function compileModule(opts?: CompileOptions): Promise<WebAssembly.Module>
export function instantiateModule(
  mod: WebAssembly.Module,
  imports?: WebAssembly.Imports
): Promise<WebAssembly.Instance | WebAssembly.WebAssemblyInstantiatedSource>
export function utf8Encode(str: string): Uint8Array
export function utf8Decode(bytes: Uint8Array | ArrayBufferView | ArrayBuffer): string
export function nowMs(): number
export function createAbortController(): AbortControllerLike

export default Player
