import { describe, expect, it, vi } from 'vitest'
import { H3Event } from 'nitro/h3'
import type { ServerRequest } from 'srvx'

import { keepRoutedEvent, routedEvent } from '../src/runtime/utils/routed-event.ts'

const fetchService = vi.hoisted(() => vi.fn())
vi.mock('nitro/services', () => ({ fetchService }))

const { default: ssrRenderer } = await import('../src/runtime/handlers/ssr-renderer.ts')

function createRequest (path: string, context?: Record<string, unknown>) {
  const request = new Request(`http://localhost${path}`) as ServerRequest
  if (context) {
    request.context = context
  }
  return request
}

describe('routed event', () => {
  it('is found through the request it was kept for without adding keys to context', () => {
    const request = createRequest('/', {})
    expect(routedEvent(request)).toBeUndefined()

    const event = new H3Event(request)
    keepRoutedEvent(event)
    expect(routedEvent(request)).toBe(event)
    expect(Object.getOwnPropertySymbols(event.context)).toEqual([])
  })

  it('is not found on a request without a context', () => {
    expect(routedEvent(createRequest('/'))).toBeUndefined()
  })

  it('isolates requests with shared, copied, or replaced contexts', () => {
    const parentRequest = createRequest('/parent', {})
    const parent = new H3Event(parentRequest)
    keepRoutedEvent(parent)

    const sharedContextRequest = createRequest('/shared', parent.context)
    expect(routedEvent(sharedContextRequest)).toBeUndefined()
    expect(routedEvent(parentRequest)).toBe(parent)

    const childRequest = createRequest('/child', { ...parent.context })
    expect(routedEvent(childRequest)).toBeUndefined()

    parentRequest.context = { ...parent.context }
    expect(routedEvent(parentRequest)).toBeUndefined()

    const child = new H3Event(childRequest)
    keepRoutedEvent(child)
    expect(routedEvent(childRequest)).toBe(child)
  })

  it('keeps the routed event when forwarding to the ssr service', async () => {
    const event = new H3Event(createRequest('/', {}))
    const response = new Response('ok')
    fetchService.mockImplementationOnce((service: string, request: ServerRequest) => {
      expect(service).toBe('ssr')
      expect(request).toBe(event.req)
      expect(routedEvent(request)).toBe(event)
      return Promise.resolve(response)
    })

    expect(await ssrRenderer(event)).toBe(response)
    expect(fetchService).toHaveBeenCalledOnce()
  })
})
