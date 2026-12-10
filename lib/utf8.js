import b4a from 'b4a'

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
