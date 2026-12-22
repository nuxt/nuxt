import { afterAll, beforeAll, describe, expect, it, onTestFinished } from 'vitest'
import { connect } from 'node:net'
import v8 from 'node:v8'
import vm from 'node:vm'
import { H3, HTTPError, readBody, serve } from 'nitro/h3'
import type { H3Event } from 'nitro/h3'
import { defineEventHandler, defineHandler } from '../src/runtime/server.ts'
import { bufferRequestBody } from '../src/runtime/utils/body.ts'
import { readBody as readLegacyBody } from '../../nitro-compat/src/runtime/h3-v1.ts'

v8.setFlagsFromString('--expose-gc')
const runGC = vm.runInNewContext('gc') as () => void

function withTimeout<T> (promise: Promise<T>, label: string): Promise<T> {
  return Promise.race([
    promise,
    new Promise<never>((_, reject) => setTimeout(() => reject(new Error(`${label} did not settle`)), 1000)),
  ])
}

const app = new H3()

app.post('/web-then-h3', defineHandler(async (event) => {
  const web = await event.req.json()
  return { web, h3: await withTimeout(readBody(event), 'readBody') }
}))

app.post('/h3-then-web', defineEventHandler(async (event) => {
  const h3 = await readBody(event)
  return { h3, web: await withTimeout(event.req.json(), 'req.json') }
}))

app.post('/web-then-web', defineEventHandler(async (event) => {
  const first = await event.req.text()
  return { first, second: await withTimeout(event.req.text(), 'second read') }
}))

app.post('/clone', defineEventHandler(async (event) => {
  const clone = await withTimeout(event.req.clone().text(), 'clone')
  return { clone, original: await withTimeout(event.req.text(), 'original') }
}))

app.post('/formdata-then-web', defineEventHandler(async (event) => {
  const formData = await event.req.formData()
  return { field: formData.get('field'), text: await withTimeout(event.req.text(), 'req.text') }
}))

app.post('/web-then-stream', defineEventHandler(async (event) => {
  const web = await event.req.json()
  const stream = await withTimeout(new Response(event.req.body).text(), 'body stream')
  return { web, stream }
}))

app.post('/web-then-v1', defineEventHandler(async (event) => {
  const web = await event.req.json()
  return { web, v1: await withTimeout(readLegacyBody(event as H3Event), 'v1 readBody') }
}))

app.post('/v1-then-web', defineEventHandler(async (event) => {
  const v1 = await readLegacyBody(event as H3Event)
  return { v1, web: await withTimeout(event.req.json(), 'req.json') }
}))

app.post('/first-chunk', defineEventHandler(async (event) => {
  const reader = event.req.body!.getReader()
  const { value } = await reader.read()
  await reader.cancel()
  return { firstChunk: value?.byteLength ?? 0 }
}))

app.post('/stream-then-web', defineEventHandler(async (event) => {
  const stream = await new Response(event.req.body).text()
  const bodyUsed = event.req.bodyUsed
  const webError = await withTimeout(event.req.text(), 'req.text').then(() => null, (err: Error) => err.name)
  const h3Error = await withTimeout(readBody(event), 'readBody').then(() => null, (err: Error) => err.name)
  let cloneError: string | null = null
  try {
    event.req.clone()
  } catch (err) {
    cloneError = (err as Error).name
  }
  return { stream, bodyUsed, webError, h3Error, cloneError }
}))

app.post('/partial-stream-then-web', defineEventHandler(async (event) => {
  const reader = event.req.body!.getReader()
  await reader.read()
  await reader.cancel()
  const bodyUsed = event.req.bodyUsed
  const webError = await withTimeout(event.req.text(), 'req.text').then(() => null, (err: Error) => err.name)
  return { bodyUsed, webError }
}))

app.post('/locked-stream-then-web', defineEventHandler(async (event) => {
  const reader = event.req.body!.getReader()
  const webError = await withTimeout(event.req.text(), 'req.text').then(() => null, (err: Error) => err.name)
  const decoder = new TextDecoder()
  let streamed = ''
  for (;;) {
    const { done, value } = await reader.read()
    if (done) { break }
    streamed += decoder.decode(value, { stream: true })
  }
  streamed += decoder.decode()
  return { webError, streamed }
}))

app.post('/clone-stream-then-web', defineEventHandler(async (event) => {
  const cloned = event.req.clone()
  const stream = await withTimeout(new Response(cloned.body).text(), 'cloned body')
  const secondCloneError = await withTimeout(cloned.text(), 'second cloned read').then(() => null, (err: Error) => err.name)
  const web = await withTimeout(event.req.text(), 'req.text')
  const h3 = await withTimeout(readBody(event), 'readBody')
  return { stream, secondCloneError, web, h3 }
}))

app.post('/body-check-then-web', defineEventHandler(async (event) => {
  const body = event.req.body
  const hasBody = Boolean(body)
  const reader = body!.getReader()
  let lockedCloneError: string | null = null
  let lockedTextError: string | null
  try {
    try {
      event.req.clone()
    } catch (err) {
      lockedCloneError = (err as Error).name
    }
    lockedTextError = await withTimeout(event.req.text(), 'locked req.text').then(() => null, (err: Error) => err.name)
  } finally {
    reader.releaseLock()
  }
  const web = await event.req.json()
  const h3 = await withTimeout(readBody(event), 'readBody')
  return { hasBody, lockedCloneError, lockedTextError, web, h3 }
}))

app.post('/read-once', defineEventHandler(async event => ({ body: await readBody(event) })))

app.use('/middleware-then-handler', defineEventHandler(async (event) => {
  event.context.requestFromMiddleware = event.req
  event.context.fromMiddleware = await event.req.json()
}))

app.post('/middleware-then-handler', defineEventHandler(async event => ({
  middleware: event.context.fromMiddleware,
  handler: await withTimeout(readBody(event), 'readBody'),
  wrappedOnce: event.req === event.context.requestFromMiddleware,
})))

app.post('/reject-unread', defineEventHandler(() => {
  throw new HTTPError({ status: 413, statusText: 'Payload Too Large' })
}))

app.get('/ping', defineEventHandler(() => 'pong'))

const server = serve(app, { port: 0, hostname: '127.0.0.1', silent: true })
let base: string

beforeAll(async () => {
  await server.ready()
  base = server.url!.replace(/\/$/, '')
})

afterAll(async () => {
  await server.close(true)
})

function post (path: string, body: BodyInit, headers?: Record<string, string>): Promise<any> {
  return fetch(base + path, { method: 'POST', body, headers }).then(r => r.json())
}

function postJSON (path: string, body: unknown): Promise<any> {
  return post(path, JSON.stringify(body), { 'content-type': 'application/json' })
}

describe('reading a request body more than once', () => {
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

  it('serves a second read through the web request', async () => {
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

  it('serves a v1-shimmed read after the body was read through the web request', async () => {
    await expect(postJSON('/web-then-v1', { hello: 'world' })).resolves.toEqual({
      web: { hello: 'world' },
      v1: { hello: 'world' },
    })
  })

  it('serves a web read after the body was read through a v1-shimmed reader', async () => {
    await expect(postJSON('/v1-then-web', { hello: 'world' })).resolves.toEqual({
      v1: { hello: 'world' },
      web: { hello: 'world' },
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
    await expect(postJSON('/stream-then-web', { hello: 'world' })).resolves.toEqual({
      stream: '{"hello":"world"}',
      bodyUsed: true,
      webError: 'TypeError',
      h3Error: 'TypeError',
      cloneError: 'TypeError',
    })
  })

  it('rejects a web read after the body stream was cancelled', async () => {
    const body = 'a'.repeat(1024 * 1024)
    await expect(post('/partial-stream-then-web', body, { connection: 'close' })).resolves.toEqual({
      bodyUsed: true,
      webError: 'TypeError',
    })
  })

  it('rejects a web read while the raw body stream is locked without breaking the active reader', async () => {
    await expect(postJSON('/locked-stream-then-web', { hello: 'world' })).resolves.toEqual({
      webError: 'TypeError',
      streamed: '{"hello":"world"}',
    })
  })

  it('allows cloning before streaming so both branches can be read', async () => {
    await expect(postJSON('/clone-stream-then-web', { hello: 'world' })).resolves.toEqual({
      stream: '{"hello":"world"}',
      secondCloneError: 'TypeError',
      web: '{"hello":"world"}',
      h3: { hello: 'world' },
    })
  })

  it('still buffers whole-body reads after locking and releasing event.req.body without reading it', async () => {
    await expect(postJSON('/body-check-then-web', { hello: 'world' })).resolves.toEqual({
      hasBody: true,
      lockedCloneError: 'TypeError',
      lockedTextError: 'TypeError',
      web: { hello: 'world' },
      h3: { hello: 'world' },
    })
  })

  it('reads the body of a handler that reads it once', async () => {
    await expect(postJSON('/read-once', { hello: 'world' })).resolves.toEqual({ body: { hello: 'world' } })
  })

  it('serves a handler read after a middleware read the body', async () => {
    await expect(postJSON('/middleware-then-handler', { hello: 'world' })).resolves.toEqual({
      middleware: { hello: 'world' },
      handler: { hello: 'world' },
      wrappedOnce: true,
    })
  })
})

describe('a handler that responds without reading the body', () => {
  it('leaves a keep-alive connection usable for the next request', async () => {
    const { port } = new URL(base)
    const socket = connect(Number(port), '127.0.0.1')
    onTestFinished(() => { socket.destroy() })

    let received = ''
    let socketError: Error | undefined
    socket.setEncoding('latin1')
    socket.on('data', (chunk: string) => { received += chunk })
    socket.on('error', (error) => { socketError = error })
    const waitFor = async (pattern: RegExp, label: string) => {
      let timer: ReturnType<typeof setTimeout> | undefined
      try {
        await withTimeout(new Promise<void>((resolve, reject) => {
          const check = () => {
            if (pattern.test(received)) {
              resolve()
            } else if (socketError) {
              reject(socketError)
            } else {
              timer = setTimeout(check, 5)
            }
          }
          check()
        }), label)
      } finally {
        clearTimeout(timer)
      }
    }

    const body = 'x'.repeat(2 * 1024 * 1024)
    socket.write(`POST /reject-unread HTTP/1.1\r\nHost: localhost\r\nContent-Length: ${body.length}\r\n\r\n`)
    socket.write(body)
    await waitFor(/HTTP\/1\.1 413/, 'rejecting the upload')

    socket.write('GET /ping HTTP/1.1\r\nHost: localhost\r\n\r\n')
    await waitFor(/pong/, 'the next request on the same connection')
  })
})

describe('buffering a request without a body', () => {
  it('keeps `body` null after the body was read', async () => {
    const event = { req: new Request('http://localhost/', { method: 'POST' }) } as H3Event
    bufferRequestBody(event)

    await expect(event.req.text()).resolves.toBe('')
    expect(event.req.body).toBeNull()
  })
})

describe('reading request properties through the buffered request', () => {
  it('returns a non-writable, non-configurable function property unbound', () => {
    const request = new Request('http://localhost/', { method: 'POST', body: 'hello' })
    const waitUntil = (_promise: Promise<unknown>) => {}
    Object.defineProperty(request, 'waitUntil', { value: waitUntil, writable: false, configurable: false })
    const event = { req: request } as H3Event
    bufferRequestBody(event)

    expect((event.req as Request & { waitUntil: typeof waitUntil }).waitUntil).toBe(waitUntil)
  })

  it('binds a function returned by a non-configurable accessor property to the underlying request', () => {
    const request = new Request('http://localhost/', { method: 'POST', body: 'hello' })
    function getThis (this: unknown) {
      return this
    }
    Object.defineProperty(request, 'getThis', { get: () => getThis, configurable: false })
    const event = { req: request } as H3Event
    bufferRequestBody(event)

    expect((event.req as Request & { getThis: () => unknown }).getThis()).toBe(request)
  })
})

describe('streaming without buffering', () => {
  it('passes the raw body stream through without retaining consumed chunks', async () => {
    const refs: WeakRef<Uint8Array>[] = []
    let emitted = 0
    const source = new ReadableStream<Uint8Array>({
      pull (controller) {
        if (emitted >= 16) {
          controller.close()
          return
        }
        const chunk = new Uint8Array(64 * 1024).fill(emitted++)
        refs.push(new WeakRef(chunk))
        controller.enqueue(chunk)
      },
    })

    const rawRequest = new Request('http://127.0.0.1/', {
      method: 'POST',
      body: source,
      duplex: 'half',
    } as RequestInit)
    const event = { req: rawRequest } as H3Event
    bufferRequestBody(event)

    expect(event.req.body).toBe(rawRequest.body)

    const reader = event.req.body!.getReader()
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
})
