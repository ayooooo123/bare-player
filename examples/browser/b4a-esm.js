const encoder = new TextEncoder()
const decoder = new TextDecoder()

export function from(input) {
  if (typeof input === 'string') return encoder.encode(input)
  if (input instanceof Uint8Array) return new Uint8Array(input)
  if (ArrayBuffer.isView(input)) {
    return new Uint8Array(input.buffer.slice(input.byteOffset, input.byteOffset + input.byteLength))
  }
  if (input instanceof ArrayBuffer) return new Uint8Array(input.slice(0))
  return Uint8Array.from(input)
}

export function toString(buf) {
  if (!buf || buf.byteLength === 0) return ''
  return decoder.decode(buf)
}

export function alloc(size) {
  return new Uint8Array(size)
}

export function concat(list, totalLength) {
  let len = totalLength
  if (len === undefined) {
    len = 0
    for (const chunk of list) len += chunk.byteLength
  }
  const out = new Uint8Array(len)
  let offset = 0
  for (const chunk of list) {
    const view =
      chunk instanceof Uint8Array
        ? chunk
        : new Uint8Array(chunk.buffer, chunk.byteOffset, chunk.byteLength)
    out.set(view, offset)
    offset += view.byteLength
  }
  return out
}

export default { from, toString, alloc, concat }
