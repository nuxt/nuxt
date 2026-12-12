const hasBuffer = typeof Buffer !== 'undefined'
const textEncoder = new TextEncoder()

const MIN_SCRATCH_SIZE = 64 * 1024
const MAX_SCRATCH_SIZE = 4 * 1024 * 1024
const MIN_TRANSCODE_LENGTH = 2048
// coalesce only tiny chunks (e.g. Vue SSR markup tokens) into small batches so non-Latin1
// characters do not widen larger ASCII chunks into Node <26.8's slow two-byte UTF-8 write path
const MAX_BATCH_CHUNK = 32
const BATCH_SIZE = 256
const NON_LATIN1_RE = /[^\0-\xFF]/

let scratch: Uint8Array | undefined
let utf16Scratch: Buffer | undefined

type NodeBuffer = Pick<typeof import('node:buffer'), 'transcode'>

// before Node 26.8, strings with characters beyond Latin1 are written as UTF-8 much more slowly than ICU transcodes them (https://github.com/nodejs/node/pull/65324)
const nodeBuffer = hasBuffer && hasSlowUtf8Write() ? resolveTranscoder() : undefined

function hasSlowUtf8Write (): boolean {
  const versions = (globalThis as any).process?.versions
  if (!versions?.node || versions.bun || versions.deno) {
    return false
  }
  const [major = 0, minor = 0] = String(versions.node).split('.').map(Number)
  return major < 26 || (major === 26 && minor < 8)
}

function resolveTranscoder (): NodeBuffer | undefined {
  try {
    const mod = (globalThis as any).process?.getBuiltinModule?.('node:buffer') as NodeBuffer | undefined
    if (mod?.transcode && mod.transcode(Buffer.from('→', 'utf16le'), 'utf16le', 'utf8').equals(Buffer.from('→'))) {
      return mod
    }
  } catch {
    // `transcode` throws in builds without ICU
  }
}

function writeUtf8 (target: Buffer, chunk: string, offset: number): number {
  if (nodeBuffer && chunk.length >= MIN_TRANSCODE_LENGTH && NON_LATIN1_RE.test(chunk)) {
    const size = chunk.length * 2
    if (!utf16Scratch || utf16Scratch.length < size) {
      utf16Scratch = Buffer.allocUnsafeSlow(Math.max(size, (utf16Scratch?.length ?? 0) * 2))
    }
    try {
      const bytes = nodeBuffer.transcode(utf16Scratch.subarray(0, utf16Scratch.write(chunk, 0, 'utf16le')), 'utf16le', 'utf8')
      target.set(bytes, offset)
      return bytes.length
    } catch {
      // lone surrogates are left to `write`, which replaces them with U+FFFD
    } finally {
      if (utf16Scratch.length > MAX_SCRATCH_SIZE) {
        utf16Scratch = undefined
      }
    }
  }
  return target.write(chunk, offset)
}

/**
 * Encode a rendered document, given as chunks, into one UTF-8 buffer. Tiny chunks are
 * coalesced into small batches to reduce per-chunk write overhead while keeping any
 * non-Latin1 slowdown localized and passing larger chunks through directly.
 *
 * Documents are encoded through a reused buffer of at most 4MiB; larger documents get a
 * buffer of their own, which is not retained.
 */
export function encodeDocument (chunks: string[]): Uint8Array<ArrayBuffer> {
  let length = 0
  for (const chunk of chunks) { length += chunk.length }
  // UTF-8 needs at most 3 bytes per UTF-16 code unit
  const needed = length * 3
  if (needed > MAX_SCRATCH_SIZE) {
    return hasBuffer ? encodeExact(chunks) : encodeVia(chunks, new Uint8Array(needed))
  }
  if (!scratch || scratch.length < needed) {
    const size = Math.min(MAX_SCRATCH_SIZE, Math.max(needed, MIN_SCRATCH_SIZE, (scratch?.length ?? 0) * 2))
    scratch = hasBuffer ? Buffer.allocUnsafeSlow(size) : new Uint8Array(size)
  }
  return encodeVia(chunks, scratch)
}

/** Coalesce small chunks and write each piece, carrying a trailing high surrogate to the next write. */
function writeChunks (chunks: string[], write: (chunk: string, offset: number) => number): number {
  let offset = 0
  let batch = ''
  let carry = ''

  function flush (chunk: string): void {
    if (carry) {
      chunk = carry + chunk
      carry = ''
    }
    offset += write(chunk, offset)
    // checked once written, when the chunk is already flat; a lone high surrogate is written as U+FFFD
    const last = chunk.charCodeAt(chunk.length - 1)
    if (last >= 0xD800 && last <= 0xDBFF) {
      offset -= 3
      carry = chunk.slice(-1)
    }
  }

  for (const chunk of chunks) {
    if (!chunk.length) { continue }
    if (chunk.length >= MAX_BATCH_CHUNK) {
      if (batch) {
        flush(batch)
        batch = ''
      }
      flush(chunk)
    } else if (batch.length + chunk.length >= BATCH_SIZE) {
      flush(batch + chunk)
      batch = ''
    } else {
      batch += chunk
    }
  }

  if (carry || batch) {
    offset += write(carry + batch, offset)
  }
  return offset
}

function encodeVia (chunks: string[], target: Uint8Array): Uint8Array<ArrayBuffer> {
  if (hasBuffer) {
    const offset = writeChunks(chunks, (chunk, offset) => writeUtf8(target as Buffer, chunk, offset))
    return Buffer.from(target.subarray(0, offset)) as Uint8Array<ArrayBuffer>
  }
  const offset = writeChunks(chunks, (chunk, offset) => textEncoder.encodeInto(chunk, target.subarray(offset)).written)
  return target.slice(0, offset) as Uint8Array<ArrayBuffer>
}

function encodeExact (chunks: string[]): Uint8Array<ArrayBuffer> {
  let size = 0
  for (const chunk of chunks) { size += Buffer.byteLength(chunk) }
  const bytes = Buffer.allocUnsafe(size)
  return bytes.subarray(0, writeChunks(chunks, (chunk, offset) => writeUtf8(bytes, chunk, offset))) as Uint8Array<ArrayBuffer>
}
