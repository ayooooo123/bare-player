import { existsSync } from 'node:fs'
import { readFile } from 'node:fs/promises'
import { fileURLToPath } from 'node:url'
import { createAbortController } from './abort.js'
import { utf8Decode, utf8Encode } from './utf8.js'

const WASM_LITE = '../wasm/bare_player_lite.wasm'
const WASM_FULL_FALLBACKS = ['../npm/full/wasm/bare_player.wasm', '../wasm/bare_player.wasm']

const NATIVE_FILES = {
  lite: 'bare-player.bare',
  full: 'bare-player-full.bare'
}

const moduleCache = new Map()
const addonCache = new Map()
function resolveOptionalPath(specifier) {
  if (typeof import.meta.resolve !== 'function') return null
  try {
    const resolved = import.meta.resolve(specifier)
    if (!resolved || !resolved.startsWith('file:')) return null
    return fileURLToPath(new URL(resolved))
  } catch {
    return null
  }
}

function defaultWasmPath(tier) {
  if (tier === 'full') {
    const pkgPath = resolveOptionalPath('bare-player-full/wasm')
    if (pkgPath && existsSync(pkgPath)) return pkgPath
    for (const rel of WASM_FULL_FALLBACKS) {
      const p = fileURLToPath(new URL(rel, import.meta.url))
      if (existsSync(p)) return p
    }
    throw new Error(
      'Full WebAssembly engine not installed — install bare-player-full or pass wasmFullPath/wasmFullUrl'
    )
  }
  return fileURLToPath(new URL(WASM_LITE, import.meta.url))
}

async function fetchWasmBytes(url) {
  const res = await fetch(url)
  if (!res.ok && res.status !== 206) {
    throw new Error(`Failed to fetch WASM module (${res.status}): ${url}`)
  }
  return new Uint8Array(await res.arrayBuffer())
}

export async function compileModule(opts = {}) {
  if (opts.wasmModule) return opts.wasmModule
  if (opts.wasmBytes) {
    const bytes =
      opts.wasmBytes instanceof Uint8Array ? opts.wasmBytes : new Uint8Array(opts.wasmBytes)
    return WebAssembly.compile(bytes)
  }

  let cacheKey
  let bytes
  if (opts.wasmUrl) {
    const u = typeof opts.wasmUrl === 'string' ? new URL(opts.wasmUrl) : opts.wasmUrl
    cacheKey = u.href
    if (!opts.noCache && moduleCache.has(cacheKey)) return moduleCache.get(cacheKey)
    bytes = u.protocol === 'file:' ? await readFile(fileURLToPath(u)) : await fetchWasmBytes(u.href)
  } else {
    const filePath = opts.wasmPath || defaultWasmPath(opts.tier || 'lite')
    cacheKey = filePath
    if (!opts.noCache && moduleCache.has(cacheKey)) return moduleCache.get(cacheKey)
    bytes = await readFile(filePath)
  }

  const mod = await WebAssembly.compile(bytes)
  if (!opts.noCache && cacheKey) moduleCache.set(cacheKey, mod)
  return mod
}

export function instantiateModule(mod, imports) {
  return WebAssembly.instantiate(mod, imports)
}

function defaultNativePath(tier) {
  const host = `${process.platform}-${process.arch}`
  if (tier === 'lite') {
    const pkgPath = resolveOptionalPath(`bare-player-${host}/addon`)
    if (pkgPath && existsSync(pkgPath)) return pkgPath
  }
  const file = tier === 'full' ? NATIVE_FILES.full : NATIVE_FILES.lite
  for (const rel of [`../npm/${host}/prebuilds/${host}/${file}`, `../prebuilds/${host}/${file}`]) {
    const p = fileURLToPath(new URL(rel, import.meta.url))
    if (existsSync(p)) return p
  }
  return null
}

export function loadNativeAddon(opts = {}) {
  if (opts.nativeAddon) return opts.nativeAddon
  const explicit = Boolean(opts.nativePath)
  const filePath = opts.nativePath || defaultNativePath(opts.tier || 'lite')
  if (!filePath) return null
  if (!opts.noCache && addonCache.has(filePath)) return addonCache.get(filePath)
  if (!explicit && !existsSync(filePath)) return null
  const mod = { exports: {} }
  process.dlopen(mod, filePath)
  const addon = mod.exports
  if (!opts.noCache) addonCache.set(filePath, addon)
  return addon
}

export function nowMs() {
  if (typeof globalThis.performance === 'object' && globalThis.performance !== null) {
    return globalThis.performance.now()
  }
  return Date.now()
}

export { createAbortController, utf8Decode, utf8Encode }
