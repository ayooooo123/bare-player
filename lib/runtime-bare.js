import fs from 'bare-fs'
import hrtime from 'bare-hrtime'
import { fileURLToPath, pathToFileURL } from 'bare-url'
import { utf8Decode, utf8Encode } from './utf8.js'
import { createAbortController } from './abort.js'

const WASM_LITE = '../wasm/bare_player_lite.wasm'
const WASM_FULL_FALLBACKS = ['../npm/full/wasm/bare_player.wasm', '../wasm/bare_player.wasm']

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

function resolveOptionalUrl(specifier) {
  if (typeof import.meta.resolve !== 'function') return null
  try {
    const resolved = import.meta.resolve(specifier)
    return resolved ? new URL(resolved) : null
  } catch {
    return null
  }
}

function defaultWasmPath(tier) {
  if (tier === 'full') {
    const pkgUrl = resolveOptionalUrl('bare-player-full/wasm')
    if (pkgUrl && pkgUrl.protocol === 'file:') {
      const p = fileURLToPath(pkgUrl)
      if (fileExistsSync(p)) return p
    }
    for (const rel of WASM_FULL_FALLBACKS) {
      const p = fileURLToPath(new URL(rel, import.meta.url))
      if (fileExistsSync(p)) return p
    }
    throw new Error(
      'Full WebAssembly engine not installed — install bare-player-full or pass wasmFullPath/wasmFullUrl'
    )
  }
  return fileURLToPath(new URL(WASM_LITE, import.meta.url))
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
  if (tier === 'lite') {
    const pkgUrl = resolveOptionalUrl(`bare-player-${host}/addon`)
    if (pkgUrl) return pkgUrl
  }
  const file = tier === 'full' ? NATIVE_FILES.full : NATIVE_FILES.lite
  for (const rel of [`../npm/${host}/prebuilds/${host}/${file}`, `../prebuilds/${host}/${file}`]) {
    const candidate = new URL(rel, import.meta.url)
    if (candidate.protocol === 'file:' && fileExistsSync(fileURLToPath(candidate))) {
      return candidate
    }
  }
  return null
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
    const host = globalThis.Bare.Addon.host || ''
    for (const spec of host ? [`bare-player-${host}`, '..'] : ['..']) {
      try {
        const resolved = import.meta.addon(spec)
        const addon = resolved && typeof resolved === 'object' ? resolved : null
        if (addon && !opts.noCache) addonCache.set(cacheKey, addon)
        if (addon) return addon
      } catch {
        // Fall through to URL resolution
      }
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

export { createAbortController, utf8Decode, utf8Encode }
