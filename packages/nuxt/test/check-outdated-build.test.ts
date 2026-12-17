import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

vi.mock('../src/app/nuxt', () => ({
  defineNuxtPlugin: (plugin: any) => plugin,
}))

vi.mock('../src/app/composables/ready', () => ({
  onNuxtReady: (cb: () => void) => cb(),
}))

vi.mock('#build/nuxt.config.mjs', () => ({
  outdatedBuildInterval: 1000,
}))

describe('check-outdated-build plugin', () => {
  let fetchMock: ReturnType<typeof vi.fn>
  let callHook: ReturnType<typeof vi.fn>

  async function setupPlugin (buildId = 'build-1') {
    const { default: plugin } = await import('../src/app/plugins/check-outdated-build.client')
    const nuxtApp = {
      $config: { app: { buildId } },
      hooks: { callHook },
    }
    ;(typeof plugin === 'function' ? plugin : (plugin as any).setup)(nuxtApp)
  }

  beforeEach(() => {
    vi.resetModules()
    vi.clearAllMocks()
    vi.useFakeTimers()
    fetchMock = vi.fn()
    callHook = vi.fn()
    vi.stubGlobal('fetch', fetchMock)
    vi.stubGlobal('__TEST_TEST__', false)
  })

  afterEach(() => {
    vi.useRealTimers()
    vi.unstubAllGlobals()
    vi.restoreAllMocks()
  })

  it('polls latest.json without keepalive or fetching the current manifest, and stops once an update is detected', async () => {
    fetchMock
      .mockResolvedValueOnce(Response.json({ id: 'build-1', timestamp: 1 }))
      .mockResolvedValueOnce(Response.json({ id: 'build-2', timestamp: 2 }))

    await setupPlugin('build-1')

    await vi.advanceTimersByTimeAsync(1000)
    expect(fetchMock).toHaveBeenCalledTimes(1)
    const [firstUrl, firstInit] = fetchMock.mock.calls[0]!
    expect(firstUrl).toMatch(/^\/_nuxt\/builds\/latest\.json\?\d+$/)
    expect(firstInit).toEqual({ priority: 'low' })
    expect(callHook).not.toHaveBeenCalled()

    await vi.advanceTimersByTimeAsync(1000)
    expect(fetchMock).toHaveBeenCalledTimes(2)
    expect(callHook).toHaveBeenCalledWith('app:manifest:update', { id: 'build-2', timestamp: 2 })

    await vi.advanceTimersByTimeAsync(5000)
    expect(fetchMock).toHaveBeenCalledTimes(2)
  })

  it.each([
    {
      name: 'WebKit DOMException from response.json()',
      firstResponse: () => Promise.resolve({
        ok: true,
        json: () => Promise.reject(new DOMException('The string did not match the expected pattern.', 'SyntaxError')),
      }),
    },
    {
      name: 'network error',
      firstResponse: () => Promise.reject(new TypeError('Load failed')),
    },
    {
      name: 'non-ok HTTP status',
      firstResponse: () => Promise.resolve(new Response('', { status: 503 })),
    },
    {
      name: 'invalid JSON response',
      firstResponse: () => Promise.resolve(new Response('<html>fallback</html>', { status: 200 })),
    },
    {
      name: 'malformed manifest payload without id',
      firstResponse: () => Promise.resolve(Response.json({})),
    },
    {
      name: 'null manifest payload',
      firstResponse: () => Promise.resolve(Response.json(null)),
    },
    {
      name: 'empty id in manifest payload',
      firstResponse: () => Promise.resolve(Response.json({ id: '', timestamp: 2 })),
    },
    {
      name: 'non-string id in manifest payload',
      firstResponse: () => Promise.resolve(Response.json({ id: 123, timestamp: 2 })),
    },
  ])('keeps polling after $name and detects subsequent updates', async ({ firstResponse }) => {
    fetchMock
      .mockImplementationOnce(firstResponse)
      .mockResolvedValueOnce(Response.json({ id: 'build-2', timestamp: 2 }))

    await setupPlugin('build-1')

    await vi.advanceTimersByTimeAsync(1000)
    expect(fetchMock).toHaveBeenCalledTimes(1)
    expect(callHook).not.toHaveBeenCalled()

    await vi.advanceTimersByTimeAsync(1000)
    expect(fetchMock).toHaveBeenCalledTimes(2)
    expect(callHook).toHaveBeenCalledWith('app:manifest:update', { id: 'build-2', timestamp: 2 })
  })

  it('does not poll in test mode', async () => {
    vi.stubGlobal('__TEST_TEST__', true)
    await setupPlugin('build-1')

    await vi.advanceTimersByTimeAsync(5000)
    expect(fetchMock).not.toHaveBeenCalled()
  })

  it('does not poll when buildId is empty', async () => {
    await setupPlugin('')

    await vi.advanceTimersByTimeAsync(5000)
    expect(fetchMock).not.toHaveBeenCalled()
  })
})
