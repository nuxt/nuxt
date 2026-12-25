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

function writeUtf8 (target: Uint8Array, chunk: string, offset: number): number {
  if (!hasBuffer) {
    return textEncoder.encodeInto(chunk, target.subarray(offset)).written
  }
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
  return (target as Buffer).write(chunk, offset)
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

function writeChunks (chunks: string[], target: Uint8Array): number {
  let offset = 0
  let batch = ''
  let carry = ''
  for (let i = 0; i < chunks.length; i++) {
    let chunk = chunks[i]!
    if (!chunk.length) { continue }
    if (chunk.length < MAX_BATCH_CHUNK) {
      batch += chunk
      if (batch.length < BATCH_SIZE) { continue }
      chunk = batch
      batch = ''
    } else if (batch) {
      chunk = batch
      batch = ''
      i--
    }
    if (carry) {
      chunk = carry + chunk
      carry = ''
    }
    offset += writeUtf8(target, chunk, offset)
    // checked once written, when the chunk is already flat; a lone high surrogate is written as U+FFFD
    const last = chunk.charCodeAt(chunk.length - 1)
    if (last >= 0xD800 && last <= 0xDBFF) {
      offset -= 3
      carry = chunk.slice(-1)
    }
  }
  if (carry || batch) {
    offset += writeUtf8(target, carry + batch, offset)
  }
  return offset
}

function encodeVia (chunks: string[], target: Uint8Array): Uint8Array<ArrayBuffer> {
  const offset = writeChunks(chunks, target)
  return hasBuffer ? Buffer.from(target.subarray(0, offset)) as Uint8Array<ArrayBuffer> : target.slice(0, offset)
}

function encodeExact (chunks: string[]): Uint8Array<ArrayBuffer> {
  let size = 0
  for (const chunk of chunks) { size += Buffer.byteLength(chunk) }
  const bytes = Buffer.allocUnsafe(size)
  return bytes.subarray(0, writeChunks(chunks, bytes)) as Uint8Array<ArrayBuffer>
}
