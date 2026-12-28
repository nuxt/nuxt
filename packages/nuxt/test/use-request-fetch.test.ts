import { afterEach, describe, expect, it, vi } from 'vitest'
import { createFetch } from 'ofetch'

const nativeFetch = vi.fn((_request: unknown, _options: unknown, _parent?: unknown) => Promise.resolve(new Response('ok')))
const nuxtApp: { ssrContext?: { event?: unknown } } = {}

vi.doMock('#build/fetch', () => ({
  $fetch: createFetch({ fetch: nativeFetch as unknown as typeof globalThis.fetch }),
}))

vi.doMock('../src/app/nuxt', () => ({
  useNuxtApp: () => nuxtApp,
}))

const { useRequestFetch } = await import('../src/app/composables/ssr.ts')

function makeEvent (context: Record<string, unknown>) {
  return {
    req: new Request('http://localhost/page', { headers: { cookie: 'session=1' } }),
    context,
  }
}

describe('useRequestFetch', () => {
  afterEach(() => {
    nativeFetch.mockClear()
    nuxtApp.ssrContext = undefined
  })

  it('forwards `~rendering-error` while isolating other `nuxt` request state', async () => {
    const event = makeEvent({
      custom: 'kept',
      nuxt: { '~rendering-error': true, 'noSSR': true, 'prerenderRoutes': ['/a'] },
    })
    nuxtApp.ssrContext = { event }

    await useRequestFetch()('/api/session')

    expect(nativeFetch).toHaveBeenCalledTimes(1)
    const parent = nativeFetch.mock.calls[0]![2] as { req: Request, context: Record<string, unknown> }
    expect(parent.req).toBe(event.req)
    expect(parent.context).toEqual({
      custom: 'kept',
      nuxt: { '~rendering-error': true },
    })
  })

  it('drops `nuxt` request state when not rendering an error', async () => {
    const event = makeEvent({
      custom: 'kept',
      nuxt: { noSSR: true, prerenderRoutes: ['/a'] },
    })
    nuxtApp.ssrContext = { event }

    await useRequestFetch()('/api/session')

    expect(nativeFetch).toHaveBeenCalledTimes(1)
    const parent = nativeFetch.mock.calls[0]![2] as { req: Request, context: Record<string, unknown> }
    expect(parent.context).toEqual({
      custom: 'kept',
      nuxt: undefined,
    })
  })
})
