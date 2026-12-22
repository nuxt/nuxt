import { createServer } from 'node:http'
import type { IncomingMessage, ServerResponse } from 'node:http'
import type { AddressInfo } from 'node:net'
import { Readable } from 'node:stream'
import v8 from 'node:v8'
import vm from 'node:vm'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { createApp, createEvent, createRouter, eventHandler, readBody, readRawBody, toNodeListener } from 'h3'
import type { H3Event } from 'h3'

import { toPortableEvent } from '../src/runtime/utils/event.ts'

v8.setFlagsFromString('--expose-gc')
const runGC = vm.runInNewContext('gc') as () => void

const RAW_BODY = Symbol.for('h3RawBody')

function withTimeout<T> (promise: Promise<T>, label: string): Promise<T> {
  return Promise.race([
    promise,
    new Promise<never>((_, reject) => setTimeout(() => reject(new Error(`${label} did not settle`)), 1000)),
  ])
}

const app = createApp()
const router = createRouter()

router.post('/web-then-h3', eventHandler(async (event) => {
  const web = await toPortableEvent(event).req.json()
  return { web, h3: await withTimeout(readBody(event), 'readBody') }
}))

router.post('/h3-then-web', eventHandler(async (event) => {
  const h3 = await readBody(event)
  return { h3, web: await withTimeout(toPortableEvent(event).req.json(), 'req.json') }
}))

router.post('/web-then-web', eventHandler(async (event) => {
  const first = await toPortableEvent(event).req.text()
  return { first, second: await withTimeout(toPortableEvent(event).req.clone().text(), 'clone') }
}))

router.post('/clone', eventHandler(async (event) => {
  const request = toPortableEvent(event).req
  const clone = await withTimeout(request.clone().text(), 'clone')
  return { clone, original: await withTimeout(request.text(), 'original') }
}))

router.post('/formdata-then-h3', eventHandler(async (event) => {
  const formData = await toPortableEvent(event).req.formData()
  return { field: formData.get('field'), h3: await withTimeout(readRawBody(event), 'readRawBody') }
}))

router.post('/web-twice', eventHandler(async (event) => {
  const request = toPortableEvent(event).req
  const first = await request.text()
  return { first, second: await withTimeout(request.text(), 'second read') }
}))

router.post('/formdata-then-web', eventHandler(async (event) => {
  const request = toPortableEvent(event).req
  const formData = await request.formData()
  return { field: formData.get('field'), text: await withTimeout(request.text(), 'req.text') }
}))

router.post('/web-then-stream', eventHandler(async (event) => {
  const request = toPortableEvent(event).req
  const web = await request.json()
  return { web, stream: await withTimeout(new Response(request.body).text(), 'body stream') }
}))

router.post('/first-chunk', eventHandler(async (event) => {
  const reader = toPortableEvent(event).req.body!.getReader()
  const { value } = await reader.read()
  await reader.cancel()
  return { firstChunk: value?.byteLength ?? 0 }
}))

router.post('/stream-then-h3', eventHandler(async (event) => {
  const request = toPortableEvent(event).req
  const stream = await new Response(request.body).text()
  const bodyUsed = request.bodyUsed
  const h3Error = await withTimeout(readBody(event), 'readBody').then(() => null, (err: Error) => err.name)
  const rawError = await withTimeout(readRawBody(event), 'readRawBody').then(() => null, (err: Error) => err.name)
  const webError = await withTimeout(request.text(), 'req.text').then(() => null, (err: Error) => err.name)
  let cloneError: string | null = null
  try {
    request.clone()
  } catch (err) {
    cloneError = (err as Error).name
  }
  return { stream, bodyUsed, h3Error, rawError, webError, cloneError }
}))

router.post('/partial-stream-then-h3', eventHandler(async (event) => {
  const request = toPortableEvent(event).req
  const reader = request.body!.getReader()
  await reader.read()
  await reader.cancel()
  const bodyUsed = request.bodyUsed
  const h3Error = await withTimeout(readRawBody(event), 'readRawBody').then(() => null, (err: Error) => err.name)
  const webError = await withTimeout(request.text(), 'req.text').then(() => null, (err: Error) => err.name)
  return { bodyUsed, h3Error, webError }
}))

router.post('/clone-stream-then-h3', eventHandler(async (event) => {
  const request = toPortableEvent(event).req
  const reader = request.body!.getReader()
  let lockedCloneError: string | null = null
  try {
    request.clone()
  } catch (err) {
    lockedCloneError = (err as Error).name
  } finally {
    reader.releaseLock()
  }
  const cloned = request.clone()
  const distinct = cloned !== request
  const stream = await withTimeout(new Response(cloned.body).text(), 'cloned body')
  const secondCloneError = await withTimeout(cloned.text(), 'second cloned read').then(() => null, (err: Error) => err.name)
  const web = await withTimeout(request.text(), 'req.text')
  const h3 = await withTimeout(readBody(event), 'readBody')
  return { lockedCloneError, distinct, stream, secondCloneError, web, h3 }
}))

router.post('/body-check-then-h3', eventHandler(async (event) => {
  const request = toPortableEvent(event).req
  const body = request.body
  const hasBody = Boolean(body)
  const reader = body!.getReader()
  let lockedTextError: string | null
  try {
    lockedTextError = await withTimeout(request.text(), 'locked req.text').then(() => null, (err: Error) => err.name)
  } finally {
    reader.releaseLock()
  }
  const web = await request.json()
  const h3 = await withTimeout(readBody(event), 'readBody')
  return { hasBody, lockedTextError, web, h3 }
}))

router.post('/cancel-body-after-clone', eventHandler(async (event) => {
  const request = toPortableEvent(event).req
  const body = request.body!
  const cloned = request.clone()
  await body.cancel()
  const text = await withTimeout(cloned.text(), 'cloned text after cancel')
  const h3 = await withTimeout(readBody(event), 'readBody after cancel')
  return { text, h3 }
}))

let unreadHeadersEvent: H3Event | undefined
router.post('/unread-headers', eventHandler((event) => {
  unreadHeadersEvent = event
  return { contentType: toPortableEvent(event).req.headers.get('content-type') }
}))

app.use('/middleware-then-handler', eventHandler(async (event) => {
  const portable = toPortableEvent(event)
  event.context.requestFromMiddleware = portable.req
  event.context.fromMiddleware = await portable.req.json()
}))

router.post('/middleware-then-handler', eventHandler(async event => ({
  middleware: event.context.fromMiddleware,
  handler: await withTimeout(readBody(event), 'readBody'),
  sameRequest: toPortableEvent(event).req === event.context.requestFromMiddleware,
})))

let unreadEvent: H3Event | undefined
router.post('/unread', eventHandler((event) => {
  unreadEvent = event
  return { url: toPortableEvent(event).url.pathname }
}))

app.use(router)

const server = createServer(toNodeListener(app))
let base: string

beforeAll(async () => {
  await new Promise<void>(resolve => server.listen(0, () => resolve()))
  base = `http://localhost:${(server.address() as AddressInfo).port}`
})

afterAll(() => {
  server.close()
})

function post (path: string, body: BodyInit, headers?: Record<string, string>): Promise<any> {
  return fetch(base + path, { method: 'POST', body, headers }).then(r => r.json())
}

function postJSON (path: string, body: unknown): Promise<any> {
  return post(path, JSON.stringify(body), { 'content-type': 'application/json' })
}

describe('portable event body', () => {
  it('serves an h3 read after the body was read through the web request', async () => {
    await expect(postJSON('/web-then-h3', { hello: 'world' })).resolves.toEqual({
      web: { hello: 'world' },
      h3: { hello: 'world' },
    })
  })

  it('serves a web read after the body was read through h3', async () => {
    await expect(postJSON('/h3-then-web', { hello: 'world' })).resolves.toEqual({
      h3: { hello: 'world' },
      web: { hello: 'world' },
    })
  })

  it('clones a request whose body has already been read', async () => {
    await expect(postJSON('/web-then-web', { hello: 'world' })).resolves.toEqual({
      first: '{"hello":"world"}',
      second: '{"hello":"world"}',
    })
  })

  it('reads a clone and the request it was cloned from', async () => {
    await expect(postJSON('/clone', { hello: 'world' })).resolves.toEqual({
      clone: '{"hello":"world"}',
      original: '{"hello":"world"}',
    })
  })

  it('serves an h3 read after form data was read through the web request', async () => {
    const formData = new FormData()
    formData.set('field', 'value')
    const result = await post('/formdata-then-h3', formData)
    expect(result.field).toBe('value')
    expect(result.h3).toContain('name="field"')
  })

  it('serves a second read through the same web request', async () => {
    await expect(postJSON('/web-twice', { hello: 'world' })).resolves.toEqual({
      first: '{"hello":"world"}',
      second: '{"hello":"world"}',
    })
  })

  it('serves a text read after form data was read through the web request', async () => {
    const formData = new FormData()
    formData.set('field', 'value')
    const result = await post('/formdata-then-web', formData)

    expect(result.field).toBe('value')
    expect(result.text).toContain('name="field"')
  })

  it('serves the body as a stream after it was read through the web request', async () => {
    await expect(postJSON('/web-then-stream', { hello: 'world' })).resolves.toEqual({
      web: { hello: 'world' },
      stream: '{"hello":"world"}',
    })
  })

  it('streams the body without reading it in full', async () => {
    let sent = 0
    const body = new ReadableStream<Uint8Array>({
      pull (controller) {
        if (sent >= 64) {
          return controller.close()
        }
        sent++
        controller.enqueue(new Uint8Array(64 * 1024).fill(0x61))
      },
    })
    const result = await fetch(base + '/first-chunk', { method: 'POST', body, duplex: 'half' } as RequestInit).then(r => r.json())

    expect(result.firstChunk).toBeGreaterThan(0)
    expect(result.firstChunk).toBeLessThan(64 * 64 * 1024)
  })

  it('treats a raw body stream as one-shot', async () => {
    await expect(postJSON('/stream-then-h3', { hello: 'world' })).resolves.toEqual({
      stream: '{"hello":"world"}',
      bodyUsed: true,
      h3Error: 'TypeError',
      rawError: 'TypeError',
      webError: 'TypeError',
      cloneError: 'TypeError',
    })
  })

  it('rejects later reads after the body stream was cancelled', async () => {
    const body = 'a'.repeat(1024 * 1024)
    await expect(post('/partial-stream-then-h3', body, { connection: 'close' })).resolves.toEqual({
      bodyUsed: true,
      h3Error: 'TypeError',
      webError: 'TypeError',
    })
  })

  it('rejects cloning while locked and allows cloning before streaming once unlocked', async () => {
    await expect(postJSON('/clone-stream-then-h3', { hello: 'world' })).resolves.toEqual({
      lockedCloneError: 'TypeError',
      distinct: true,
      stream: '{"hello":"world"}',
      secondCloneError: 'TypeError',
      web: '{"hello":"world"}',
      h3: { hello: 'world' },
    })
  })

  it('keeps cloned reads working when an unread body handle is cancelled after clone()', async () => {
    await expect(postJSON('/cancel-body-after-clone', { hello: 'world' })).resolves.toEqual({
      text: '{"hello":"world"}',
      h3: { hello: 'world' },
    })
  })

  it('still buffers whole-body reads after locking and releasing event.req.body without reading it', async () => {
    await expect(postJSON('/body-check-then-h3', { hello: 'world' })).resolves.toEqual({
      hasBody: true,
      lockedTextError: 'TypeError',
      web: { hello: 'world' },
      h3: { hello: 'world' },
    })
  })

  it('serves a handler read after a middleware read the body', async () => {
    await expect(postJSON('/middleware-then-handler', { hello: 'world' })).resolves.toEqual({
      middleware: { hello: 'world' },
      handler: { hello: 'world' },
      sameRequest: true,
    })
  })

  it('leaves the request stream alone when the request is never read', async () => {
    await expect(postJSON('/unread', { hello: 'world' })).resolves.toEqual({ url: '/unread' })
    expect(RAW_BODY in unreadEvent!.node.req).toBe(false)
  })

  it('leaves the request stream alone when only req headers are read', async () => {
    await expect(postJSON('/unread-headers', { hello: 'world' })).resolves.toEqual({ contentType: 'application/json' })
    expect(RAW_BODY in unreadHeadersEvent!.node.req).toBe(false)
  })

  it('streams a body without retaining consumed chunks in memory', async () => {
    const refs: WeakRef<Buffer>[] = []
    let emitted = 0
    const nodeReq = Object.assign(new Readable({
      highWaterMark: 1,
      read () {
        if (emitted >= 16) {
          this.push(null)
          return
        }
        const chunk = Buffer.alloc(64 * 1024, emitted++)
        refs.push(new WeakRef(chunk))
        this.push(chunk)
      },
    }), {
      method: 'POST',
      url: '/upload',
      headers: { 'host': '127.0.0.1', 'transfer-encoding': 'chunked' },
      socket: {},
    }) as unknown as IncomingMessage
    const nodeRes = { once () {}, writableFinished: false } as unknown as ServerResponse
    const event = createEvent(nodeReq, nodeRes)

    const reader = toPortableEvent(event).req.body!.getReader()
    for (let i = 0; i < 10; i++) {
      const { done, value } = await reader.read()
      expect(done).toBe(false)
      expect(value?.byteLength).toBe(64 * 1024)
    }

    await new Promise(resolve => setImmediate(resolve))
    runGC()
    await new Promise(resolve => setImmediate(resolve))
    runGC()

    const retained = refs.slice(0, 8).filter(ref => ref.deref() !== undefined)
    expect(retained).toHaveLength(0)

    await reader.cancel()
  })

  it('returns a non-writable, non-configurable function property unbound', () => {
    const nodeReq = Object.assign(Readable.from(['hello']), {
      method: 'POST',
      url: '/',
      headers: { 'host': '127.0.0.1', 'content-length': '5' },
      socket: {},
    }) as unknown as IncomingMessage
    const nodeRes = { once () {}, writableFinished: false } as unknown as ServerResponse
    const request = toPortableEvent(createEvent(nodeReq, nodeRes)).req as Request & { waitUntil: (promise: Promise<unknown>) => void }
    const waitUntil = (_promise: Promise<unknown>) => {}
    Object.defineProperty(request, 'waitUntil', { value: waitUntil, writable: false, configurable: false })

    expect(request.waitUntil).toBe(waitUntil)
  })

  it('settles cancel() while a read is pending on a stalled stream', async () => {
    const stalled = new Readable({ read () {} })
    const nodeReq = Object.assign(stalled, {
      method: 'POST',
      url: '/stalled',
      headers: { 'host': '127.0.0.1', 'transfer-encoding': 'chunked' },
      socket: {},
    }) as unknown as IncomingMessage
    const nodeRes = { once () {}, writableFinished: false } as unknown as ServerResponse
    const event = createEvent(nodeReq, nodeRes)

    const reader = toPortableEvent(event).req.body!.getReader()
    const pendingRead = reader.read()
    await new Promise(resolve => setImmediate(resolve))

    await withTimeout(reader.cancel(), 'cancel stalled stream')
    await expect(withTimeout(pendingRead, 'pending read')).resolves.toEqual({ done: true, value: undefined })

    stalled.push(Buffer.from('late'))
    stalled.push(null)
  })
})
