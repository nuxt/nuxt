import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const { getAppManifest } = vi.hoisted(() => ({
  getAppManifest: vi.fn(),
}))

vi.mock('../src/app/nuxt', () => ({
  defineNuxtPlugin: (plugin: unknown) => plugin,
}))
vi.mock('../src/app/composables/manifest', () => ({ getAppManifest }))
vi.mock('../src/app/composables/ready', () => ({
  onNuxtReady: (callback: () => void) => callback(),
}))
vi.mock('#build/nuxt.config.mjs', () => ({ outdatedBuildInterval: 1000 }))

describe('check-outdated-build plugin', () => {
  let fetchMock: ReturnType<typeof vi.fn>
  let callHook: ReturnType<typeof vi.fn>

  beforeEach(async () => {
    vi.resetModules()
    vi.clearAllMocks()
    vi.useFakeTimers()
    fetchMock = vi.fn()
    vi.stubGlobal('fetch', fetchMock)
    callHook = vi.fn()

    const plugin = (await import('../src/app/plugins/check-outdated-build.client')).default
    plugin.setup({ hooks: { callHook } } as never)
  })

  afterEach(() => {
    vi.useRealTimers()
    vi.unstubAllGlobals()
    vi.restoreAllMocks()
  })

  it('keeps polling after a transient manifest error', async () => {
    // e.g. WebKit rejecting `res.json()` when the page resumes from the background
    getAppManifest.mockRejectedValueOnce(new SyntaxError('The string did not match the expected pattern.'))
    getAppManifest.mockResolvedValueOnce({ id: 'current', timestamp: 1, prerendered: ['/'] })
    fetchMock.mockResolvedValueOnce(Response.json({ id: 'current', timestamp: 1 }))

    await vi.advanceTimersByTimeAsync(1000)
    expect(getAppManifest).toHaveBeenCalledTimes(1)
    expect(fetchMock).not.toHaveBeenCalled()

    await vi.advanceTimersByTimeAsync(1000)
    expect(getAppManifest).toHaveBeenCalledTimes(2)
    expect(fetchMock).toHaveBeenCalledTimes(1)
    expect(callHook).not.toHaveBeenCalled()
  })

  it('still reports an update when the current manifest is missing', async () => {
    const error = new Error('Could not fetch app manifest') as Error & { status: number }
    error.status = 404
    getAppManifest.mockRejectedValueOnce(error)
    fetchMock.mockResolvedValueOnce(Response.json({ id: 'newer', timestamp: 2 }))

    await vi.advanceTimersByTimeAsync(1000)

    expect(callHook).toHaveBeenCalledWith('app:manifest:update', { id: 'newer', timestamp: 2 })
  })
})
