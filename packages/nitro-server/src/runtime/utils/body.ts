import type { H3Event } from 'nitro/h3'

const BUFFERED = Symbol.for('nuxt.bufferedRequestBody')

const BODY_READ_METHODS = new Set(['arrayBuffer', 'blob', 'bytes', 'formData', 'json', 'text'])

/**
 * Serve repeated whole-body reads (`text()`, `json()`, `readBody()`, etc.) from one buffered
 * copy, while passing raw `req.body` streams through unbuffered when read first.
 */
export function bufferRequestBody (event: H3Event): void {
  const request = event.req
  // Don't touch `request.body` here: on Node, srvx creates the body stream on first access, and an
  // unread body stream stops Node from discarding the rest of the upload after the response (#37119).
  if (request.method === 'GET' || request.method === 'HEAD' || BUFFERED in request) {
    return
  }

  let buffered: Promise<ArrayBuffer> | undefined
  let hasBody = false

  const read = () => {
    if (!buffered) {
      if (request.bodyUsed || request.body?.locked) {
        return request.arrayBuffer()
      }
      hasBody = request.body !== null
      buffered = request.arrayBuffer()
    }
    return buffered
  }

  const copy = () => read().then(body => new Response(body, { headers: request.headers }))

  const stream = () => new ReadableStream<Uint8Array>({
    async pull (controller) {
      const body = await read()
      if (body.byteLength > 0) {
        controller.enqueue(new Uint8Array(body.slice(0)))
      }
      controller.close()
    },
  }, { highWaterMark: 0 })

  const proxied = new Proxy(request, {
    get (target, property) {
      if (property === BUFFERED) {
        return true
      }
      if (property === 'bodyUsed') {
        return buffered ? false : target.bodyUsed
      }
      if (property === 'body') {
        if (!buffered) {
          return target.body
        }
        return hasBody ? stream() : null
      }
      if (property === 'clone') {
        return () => {
          if (buffered) {
            return proxied
          }
          if (target.bodyUsed || target.body?.locked) {
            throw new TypeError('Request body is already used')
          }
          return target.clone()
        }
      }
      if (typeof property === 'string' && BODY_READ_METHODS.has(property)) {
        return () => copy().then(response => response[property as 'text']())
      }
      const value = Reflect.get(target, property, target)
      if (typeof value !== 'function') {
        return value
      }
      // Proxy invariant: a non-configurable, non-writable data property must be returned unchanged.
      const descriptor = Reflect.getOwnPropertyDescriptor(target, property)
      return descriptor && !descriptor.configurable && descriptor.writable === false ? value : value.bind(target)
    },
    has (target, property) {
      return property === BUFFERED || Reflect.has(target, property)
    },
  })

  ;(event as { req: H3Event['req'] }).req = proxied
}
