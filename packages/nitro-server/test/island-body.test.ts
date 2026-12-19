import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import { H3Event } from 'nitro/h3'
import { MAX_ISLAND_BODY_BYTES, MAX_ISLAND_DRAIN_BYTES } from '../src/runtime/utils/island-props.ts'

vi.mock('#internal/nuxt/nitro-config.mjs', () => ({ NUXT_SHARED_DATA: false }))
vi.mock('#internal/nuxt/dev-client-css', () => ({ getDevClientCss: () => undefined }))
vi.mock('nitro/kv', () => ({ useKV: () => ({ getItem: () => null, setItem: () => {} }) }))

const ISLAND_URL = 'http://localhost/__nuxt_island/Foo_abc.json'
const CHUNK_BYTES = 64 * 1024

describe('island handler request body', () => {
  beforeAll(() => {
    vi.stubGlobal('__TEST_PRERENDER__', false)
  })

  afterAll(() => {
    vi.unstubAllGlobals()
  })

  it('refuses a body declared over the drain cap without reading it', async () => {
    const body = countedStream(Infinity)
    const request = new Request(ISLAND_URL, {
      method: 'POST',
      body: body.stream,
      headers: { 'content-length': String(MAX_ISLAND_DRAIN_BYTES + 1) },
      duplex: 'half',
    } as RequestInit)

    await expect(callHandler(request)).rejects.toMatchObject({ status: 413 })
    expect(body.pulled()).toBe(0)
  })

  it('drains a chunked body over the body cap, then refuses it', async () => {
    const chunks = Math.ceil(MAX_ISLAND_BODY_BYTES / CHUNK_BYTES) + 2
    const body = countedStream(chunks)
    const request = new Request(ISLAND_URL, { method: 'POST', body: body.stream, duplex: 'half' } as RequestInit)

    await expect(callHandler(request)).rejects.toMatchObject({ status: 413 })
    expect(body.pulled()).toBe(chunks)
    expect(body.cancelled()).toBe(false)
  })

  it('stops reading a chunked body at the drain cap', async () => {
    const body = countedStream(Infinity)
    const request = new Request(ISLAND_URL, { method: 'POST', body: body.stream, duplex: 'half' } as RequestInit)

    await expect(callHandler(request)).rejects.toMatchObject({ status: 413 })
    expect(body.cancelled()).toBe(true)
    expect(body.pulled() * CHUNK_BYTES).toBeLessThanOrEqual(MAX_ISLAND_DRAIN_BYTES + 2 * CHUNK_BYTES)
  })

  it('bounds draining when an oversized content-length understates the actual stream', async () => {
    const chunks = Math.ceil(MAX_ISLAND_DRAIN_BYTES / CHUNK_BYTES) + 4
    const body = countedStream(chunks)
    const request = new Request(ISLAND_URL, {
      method: 'POST',
      body: body.stream,
      headers: { 'content-length': String(MAX_ISLAND_BODY_BYTES + 1) },
      duplex: 'half',
    } as RequestInit)

    await expect(callHandler(request)).rejects.toMatchObject({ status: 413 })
    expect(body.cancelled()).toBe(true)
    expect(body.pulled()).toBeLessThan(chunks)
    expect(body.pulled() * CHUNK_BYTES).toBeLessThanOrEqual(MAX_ISLAND_DRAIN_BYTES + 2 * CHUNK_BYTES)
  })
})

async function callHandler (request: Request): Promise<Response> {
  const { default: handler } = await import('../src/runtime/handlers/island.ts')
  return handler(new H3Event(request))
}

function countedStream (chunks: number) {
  let pulled = 0
  let cancelled = false
  const chunk = new Uint8Array(CHUNK_BYTES).fill(0x20)
  const stream = new ReadableStream<Uint8Array>({
    pull (controller) {
      if (pulled >= chunks) {
        controller.close()
        return
      }
      pulled++
      controller.enqueue(chunk)
    },
    cancel () {
      cancelled = true
    },
  }, { highWaterMark: 0 })
  return { stream, pulled: () => pulled, cancelled: () => cancelled }
}
