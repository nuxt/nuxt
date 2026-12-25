import process from 'node:process'
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest'

const textEncoder = new TextEncoder()
const textDecoder = new TextDecoder()
const decode = (bytes: Uint8Array) => textDecoder.decode(bytes)
const [HIGH, LOW] = '😀'.split('') as [string, string]
const ALMOST_FULL_BATCH = [...Array.from({ length: 8 }, () => 'a'.repeat(31)), 'a'.repeat(7)]
const nodeVersion = process.versions.node

function stubNodeVersion (version: string) {
  Object.defineProperty(process.versions, 'node', { value: version, configurable: true })
}

describe.each([
  ['with Buffer (Node 24)', false, '24.0.0'],
  ['with Buffer (Node 26.8)', false, '26.8.0'],
  ['without Buffer', true, '24.0.0'],
])('encodeDocument %s', (_, stubBuffer, version) => {
  let encodeDocument: (chunks: string[]) => Uint8Array<ArrayBuffer>

  beforeAll(async () => {
    stubNodeVersion(version)
    if (stubBuffer) {
      vi.stubGlobal('Buffer', undefined)
    }
    vi.resetModules()
    ;({ encodeDocument } = await import('../src/runtime/server/renderer/encode'))
  })

  afterAll(() => {
    vi.unstubAllGlobals()
    stubNodeVersion(nodeVersion)
  })

  it('encodes chunks as their concatenation', () => {
    const chunks = ['<!DOCTYPE html><html>', '<p>plain</p>', '<p>View →</p>', '<p>日本語 😀</p>', '</html>']
    expect(decode(encodeDocument(chunks))).toBe(chunks.join(''))
  })

  it('keeps a surrogate pair split across chunks', () => {
    expect(decode(encodeDocument(['<p>', HIGH, '', LOW, '</p>']))).toBe('<p>😀</p>')
    expect(decode(encodeDocument(['<p>', HIGH]))).toBe('<p>\uFFFD')
  })

  it('handles empty input and empty chunks', () => {
    expect(encodeDocument([]).byteLength).toBe(0)
    expect(decode(encodeDocument(['', 'a', '']))).toBe('a')
  })

  it.each([
    ['within the reused buffer', 10],
    ['larger than the reused buffer', 20],
  ])('encodes a document %s', (_, count) => {
    const chunk = LOW + 'x'.repeat(100_000) + '→' + HIGH
    const chunks = Array.from({ length: count }, () => chunk)
    encodeDocument(['small'])
    const bytes = encodeDocument(chunks)
    const expected = textEncoder.encode(chunks.join(''))
    expect(bytes.byteLength).toBe(expected.byteLength)
    expect(decode(bytes)).toBe(decode(expected))
  })

  it.each([
    ['ASCII', 'x'],
    ['Latin1', 'é'],
    ['non-Latin1', '日本語 →'],
    ['a surrogate pair', '😀'],
    ['a lone surrogate', '\uD83D x \uDE00'],
  ])('encodes a large chunk containing %s', (_, content) => {
    const chunk = '<p>' + 'a'.repeat(5000) + content + 'b'.repeat(5000) + '</p>'
    const expected = textEncoder.encode(`<html>${chunk}😀${chunk}</html>`)
    expect(new Uint8Array(encodeDocument(['<html>', chunk, '😀', chunk, '</html>']))).toEqual(expected)
  })

  it('returns bytes that are independent of later calls', () => {
    const first = encodeDocument(['first'])
    encodeDocument(['second'])
    expect(decode(first)).toBe('first')
  })

  it('coalesces small chunks while writing large chunks directly', () => {
    const write = stubBuffer
      ? vi.spyOn(TextEncoder.prototype, 'encodeInto')
      : vi.spyOn(Buffer.prototype, 'write')
    try {
      const tiny = Array.from({ length: 40 }, () => '<span>hi</span>')
      encodeDocument(tiny)
      expect(write.mock.calls.length).toBeLessThan(tiny.length / 4)

      write.mockClear()
      const large = 'a'.repeat(64)
      encodeDocument(['→', large])
      expect(write).toHaveBeenCalledTimes(2)
      expect(write.mock.calls[1]![0]).toBe(large)
    } finally {
      write.mockRestore()
    }
  })

  it.each([
    ['coalesced non-Latin1 chunks', Array.from({ length: 40 }, (_, i) => [
      '<li class="item">View →</li>',
      '<p>日本語テキスト 😀🎉</p>',
      '<a href="/café">Café / €42</a>',
      '<div>plain ascii chunk</div>',
    ][i % 4]!)],
    ['split surrogate across a 256 code-unit batch boundary', [...ALMOST_FULL_BATCH, HIGH, '', LOW, 'b']],
    ['split surrogate across a batch-to-direct boundary', ['a'.repeat(20) + HIGH, LOW + 'b'.repeat(40)]],
    ['split surrogate from a lone high-surrogate batch into a direct chunk', [HIGH, LOW + 'b'.repeat(40)]],
    ['split surrogate across a direct-to-batch boundary', ['a'.repeat(40) + HIGH, LOW, ...ALMOST_FULL_BATCH, 'b']],
    ['trailing lone high surrogate at a batch boundary', [...ALMOST_FULL_BATCH, HIGH]],
    ['lone high surrogate followed by a large chunk and low surrogate', [...ALMOST_FULL_BATCH, HIGH, 'x'.repeat(256), LOW]],
    ['mixed empty, tiny, and large chunks', ['', '<a>', '', 'x'.repeat(2000), '<b>', '→'.repeat(10), '</b>', 'y'.repeat(2500) + '→', '', '</a>']],
  ])('encodes %s byte-for-byte', (_, chunks) => {
    const expected = textEncoder.encode(chunks.join(''))
    expect(new Uint8Array(encodeDocument(chunks))).toEqual(expected)
  })
})

describe('encodeDocument transcoder', () => {
  afterEach(() => {
    stubNodeVersion(nodeVersion)
    vi.restoreAllMocks()
  })

  it.each([
    ['loads', '24.13.0', 1],
    ['loads', '26.7.0', 1],
    ['skips', '26.8.0', 0],
    ['skips', '27.0.0', 0],
  ])('%s the ICU transcoder on Node %s', async (_, version, calls) => {
    stubNodeVersion(version)
    const getBuiltinModule = vi.spyOn(process, 'getBuiltinModule')
    vi.resetModules()
    await import('../src/runtime/server/renderer/encode')
    expect(getBuiltinModule).toHaveBeenCalledTimes(calls)
  })
})
