import http from 'node:http'
import fs from 'node:fs/promises'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..')
const PORT = Number(process.env.PORT || process.argv[2] || 4173)

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.wasm': 'application/wasm',
  '.mkv': 'video/x-matroska',
  '.mp4': 'video/mp4',
  '.wav': 'audio/wav'
}

function resolveSafePath(urlPathname) {
  const clean = decodeURIComponent(urlPathname.split('?')[0])
  const rel = clean === '/' ? '/examples/browser/index.html' : clean
  const resolved = path.resolve(ROOT, '.' + rel)
  if (!resolved.startsWith(ROOT + path.sep) && resolved !== ROOT) return null
  return resolved
}

const server = http.createServer(async (req, res) => {
  try {
    if ((req.url || '').split('?')[0] === '/favicon.ico') {
      res.writeHead(204)
      res.end()
      return
    }
    const filePath = resolveSafePath(req.url || '/')
    if (!filePath) {
      res.writeHead(403)
      res.end('Forbidden')
      return
    }
    let target = filePath
    let stat = await fs.stat(target).catch(() => null)
    if (stat && stat.isDirectory()) {
      target = path.join(target, 'index.html')
      stat = await fs.stat(target).catch(() => null)
    }
    if (!stat || !stat.isFile()) {
      res.writeHead(404)
      res.end('Not found')
      return
    }
    const ext = path.extname(target).toLowerCase()
    const body = await fs.readFile(target)
    res.writeHead(200, {
      'Content-Type': MIME[ext] || 'application/octet-stream',
      'Content-Length': String(body.byteLength),
      'Cache-Control': 'no-cache'
    })
    res.end(body)
  } catch (err) {
    res.writeHead(500)
    res.end(String(err))
  }
})

server.listen(PORT, '127.0.0.1', () => {
  const addr = server.address()
  console.log(`bare-player browser demo running at http://127.0.0.1:${addr.port}/examples/browser/`)
})
