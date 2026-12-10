import { createAbortController } from './abort.js'
import { utf8Decode, utf8Encode } from './utf8.js'

const WASM_FILES = {
  lite: '../wasm/bare_player_lite.wasm',
  full: '../npm/full/wasm/bare_player.wasm'
}

const moduleCache = new Map()

function resolveWasmUrl(opts) {
  if (opts.wasmUrl) return String(opts.wasmUrl)
  if (opts.wasmPath) return String(opts.wasmPath)
  const rel = opts.tier === 'full' ? WASM_FILES.full : WASM_FILES.lite
  return new URL(rel, import.meta.url).href
}

export async function compileModule(opts = {}) {
  if (opts.wasmModule) return opts.wasmModule
  if (opts.wasmBytes) {
    const bytes =
      opts.wasmBytes instanceof Uint8Array ? opts.wasmBytes : new Uint8Array(opts.wasmBytes)
    return WebAssembly.compile(bytes)
  }

  const url = resolveWasmUrl(opts)
  if (!opts.noCache && moduleCache.has(url)) return moduleCache.get(url)

  const resp = await fetch(url)
  if (!resp.ok && resp.status !== 206) {
    const hint = opts.tier === 'full' ? ' (install bare-player-full or pass wasmFullUrl)' : ''
    throw new Error(`Failed to fetch WASM module (${resp.status}): ${url}${hint}`)
  }

  let mod = null
  if (typeof WebAssembly.compileStreaming === 'function' && typeof resp.clone === 'function') {
    try {
      mod = await WebAssembly.compileStreaming(resp.clone())
    } catch (err) {
      void err
    }
  }
  if (!mod) {
    const bytes = await resp.arrayBuffer()
    mod = await WebAssembly.compile(bytes)
  }

  if (!opts.noCache) moduleCache.set(url, mod)
  return mod
}

export function instantiateModule(mod, imports) {
  return WebAssembly.instantiate(mod, imports)
}

export function loadNativeAddon() {
  return null
}

export function nowMs() {
  if (typeof globalThis.performance === 'object' && globalThis.performance !== null) {
    return globalThis.performance.now()
  }
  return Date.now()
}

export { createAbortController, utf8Decode, utf8Encode }
