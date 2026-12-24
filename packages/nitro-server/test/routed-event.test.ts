import { describe, expect, it } from 'vitest'
import { H3Event } from 'nitro/h3'
import type { ServerRequest } from 'srvx'

import { keepRoutedEvent, routedEvent } from '../src/runtime/utils/routed-event.ts'

function createRequest (path: string, context: Record<string, unknown> = {}) {
  return Object.assign(new Request(`http://localhost${path}`), { context }) as ServerRequest
}

describe('routed event', () => {
  it('is found through the request it was kept for', () => {
    const request = createRequest('/')
    expect(routedEvent(request)).toBeUndefined()

    const event = new H3Event(request)
    keepRoutedEvent(event)
    expect(routedEvent(request)).toBe(event)
  })

  it('is not found on a request without a context', () => {
    expect(routedEvent(new Request('http://localhost/') as ServerRequest)).toBeUndefined()
  })

  it('is not taken from a parent request whose context was copied', () => {
    const parent = new H3Event(createRequest('/parent'))
    keepRoutedEvent(parent)

    const request = createRequest('/child', { ...parent.context })
    expect(routedEvent(request)).toBeUndefined()

    const event = new H3Event(request)
    keepRoutedEvent(event)
    expect(routedEvent(request)).toBe(event)
  })
})
