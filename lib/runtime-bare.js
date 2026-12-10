import b4a from 'b4a'
import fs from 'bare-fs'
import hrtime from 'bare-hrtime'
import { fileURLToPath, pathToFileURL } from 'bare-url'
import { createAbortController } from './abort.js'

const WASM_FILES = {
  lite: '../wasm/bare_player_lite.wasm',
  full: '../wasm/bare_player.wasm'
}

const NATIVE_FILES = {
  lite: 'bare-player.bare',
  full: 'bare-player-full.bare'
}

const moduleCache = new Map()
const addonCache = new Map()
let cachedWasmApi = null

async function getWasmApi() {
  if (cachedWasmApi) return cachedWasmApi
  if (typeof globalThis.WebAssembly === 'object' && globalThis.WebAssembly !== null) {
    cachedWasmApi = globalThis.WebAssembly
    return cachedWasmApi
  }
  const mod = await import('bare-wasm')
  cachedWasmApi = mod.default || mod
  return cachedWasmApi
}

function defaultWasmPath(tier) {
  const rel = tier === 'full' ? WASM_FILES.full : WASM_FILES.lite
  return fileURLToPath(new URL(rel, import.meta.url))
}

function readFileAsync(filePath) {
  return new Promise((resolve, reject) => {
    fs.readFile(filePath, (err, data) => {
      if (err) reject(err)
      else resolve(data)
    })
  })
}

function resolvePathOverride(opts) {
  if (opts.wasmPath) return opts.wasmPath
  if (opts.wasmUrl) {
    const u = typeof opts.wasmUrl === 'string' ? new URL(opts.wasmUrl) : opts.wasmUrl
    if (u.protocol === 'file:') return fileURLToPath(u)
  }
  return defaultWasmPath(opts.tier || 'lite')
}

async function withLoopRef(fn) {
  // Bare's V8 background WebAssembly compile/instantiate threads do not ref the
  // libuv loop; hold a lightweight timer while the promise is pending so short
  // scripts cannot exit mid-compile.
  const keepAlive = setInterval(() => {}, 60_000)
  try {
    return await fn()
  } finally {
    clearInterval(keepAlive)
  }
}

export async function compileModule(opts = {}) {
  const Wasm = await getWasmApi()
  if (opts.wasmModule) return opts.wasmModule
  if (opts.wasmBytes) {
    const bytes =
      opts.wasmBytes instanceof Uint8Array ? opts.wasmBytes : new Uint8Array(opts.wasmBytes)
    return withLoopRef(() => Wasm.compile(bytes))
  }
  const filePath = resolvePathOverride(opts)
  if (!opts.noCache && moduleCache.has(filePath)) {
    return moduleCache.get(filePath)
  }
  const bytes = await readFileAsync(filePath)
  const mod = await withLoopRef(() => Wasm.compile(bytes))
  if (!opts.noCache) moduleCache.set(filePath, mod)
  return mod
}

export async function instantiateModule(mod, imports) {
  const Wasm = await getWasmApi()
  return withLoopRef(() => Wasm.instantiate(mod, imports))
}

function defaultNativeUrl(tier) {
  const host =
    typeof globalThis.Bare === 'object' &&
    globalThis.Bare !== null &&
    globalThis.Bare.Addon &&
    globalThis.Bare.Addon.host
      ? globalThis.Bare.Addon.host
      : ''
  if (!host) return null
  const file = tier === 'full' ? NATIVE_FILES.full : NATIVE_FILES.lite
  return new URL(`../prebuilds/${host}/${file}`, import.meta.url)
}

function fileExistsSync(filePath) {
  try {
    fs.statSync(filePath)
    return true
  } catch {
    return false
  }
}

export function loadNativeAddon(opts = {}) {
  if (opts.nativeAddon) return opts.nativeAddon
  if (typeof globalThis.Bare !== 'object' || !globalThis.Bare || !globalThis.Bare.Addon) {
    return null
  }
  const tier = opts.tier || 'lite'
  const explicit = Boolean(opts.nativePath)
  if (!explicit && tier === 'lite' && typeof import.meta.addon === 'function') {
    const cacheKey = 'addon:lite'
    if (!opts.noCache && addonCache.has(cacheKey)) return addonCache.get(cacheKey)
    try {
      const resolved = import.meta.addon('..')
      const addon = resolved && typeof resolved === 'object' ? resolved : null
      if (addon && !opts.noCache) addonCache.set(cacheKey, addon)
      if (addon) return addon
    } catch {
      // Fall through to prebuilds/<host>/bare-player.bare check
    }
  }
  let url = null
  if (opts.nativePath) {
    url =
      opts.nativePath instanceof URL
        ? opts.nativePath
        : opts.nativePath.startsWith('file://')
          ? new URL(opts.nativePath)
          : pathToFileURL(opts.nativePath)
  } else {
    url = defaultNativeUrl(tier)
  }
  if (!url) return null
  const cacheKey = url.href
  if (!opts.noCache && addonCache.has(cacheKey)) return addonCache.get(cacheKey)
  if (!explicit && url.protocol === 'file:' && !fileExistsSync(fileURLToPath(url))) {
    return null
  }
  const addon = new globalThis.Bare.Addon(url).exports
  if (!opts.noCache) addonCache.set(cacheKey, addon)
  return addon
}

export function utf8Encode(str) {
  if (!str) return new Uint8Array(0)
  const buf = b4a.from(String(str), 'utf8')
  return new Uint8Array(buf.buffer, buf.byteOffset, buf.byteLength)
}

export function utf8Decode(bytes) {
  if (!bytes || bytes.byteLength === 0) return ''
  const u8 = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes)
  return b4a.toString(u8, 'utf8')
}

export function nowMs() {
  if (typeof hrtime === 'function' && typeof hrtime.bigint === 'function') {
    return Number(hrtime.bigint()) / 1e6
  }
  if (typeof hrtime === 'function') {
    const [sec, ns] = hrtime()
    return sec * 1000 + ns / 1e6
  }
  return Date.now()
}

export { createAbortController }
