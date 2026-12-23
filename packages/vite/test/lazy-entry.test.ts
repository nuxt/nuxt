import { afterEach, describe, expect, it, vi } from 'vitest'

afterEach(() => {
  vi.resetModules()
  vi.doUnmock('../src/vite.ts')
  vi.doUnmock('../src/watcher.ts')
})

describe('@nuxt/vite-builder lazy entry', () => {
  it('exposes builder metadata without loading vite or watcher runtimes', async () => {
    let viteLoaded = false
    let watcherLoaded = false
    const bundleImpl = vi.fn((nuxt: unknown) => Promise.resolve({ bundled: nuxt }))
    const setupWatcherImpl = vi.fn((nuxt: unknown) => Promise.resolve({ watched: nuxt }))

    vi.doMock('../src/vite.ts', () => {
      viteLoaded = true
      return { bundle: bundleImpl }
    })
    vi.doMock('../src/watcher.ts', () => {
      watcherLoaded = true
      return { setupWatcher: setupWatcherImpl }
    })

    const entry = await import('../src/index.ts')

    expect(entry.meta).toHaveProperty('serverEnvironment', true)
    expect(viteLoaded).toBe(false)
    expect(watcherLoaded).toBe(false)

    const fakeNuxt = { id: 'nuxt' } as any
    await expect(entry.bundle(fakeNuxt)).resolves.toEqual({ bundled: fakeNuxt })
    expect(viteLoaded).toBe(true)
    expect(watcherLoaded).toBe(false)
    expect(bundleImpl).toHaveBeenCalledExactlyOnceWith(fakeNuxt)

    await expect(entry.setupWatcher(fakeNuxt)).resolves.toEqual({ watched: fakeNuxt })
    expect(watcherLoaded).toBe(true)
    expect(setupWatcherImpl).toHaveBeenCalledExactlyOnceWith(fakeNuxt)
  })

  it('forwards rejections from lazily loaded delegates', async () => {
    let viteLoaded = false
    let watcherLoaded = false
    const bundleError = new Error('bundle failed')
    const watcherError = new Error('watcher failed')
    vi.doMock('../src/vite.ts', () => {
      viteLoaded = true
      return { bundle: vi.fn(() => Promise.reject(bundleError)) }
    })
    vi.doMock('../src/watcher.ts', () => {
      watcherLoaded = true
      return { setupWatcher: vi.fn(() => Promise.reject(watcherError)) }
    })

    const entry = await import('../src/index.ts')
    expect(viteLoaded).toBe(false)
    expect(watcherLoaded).toBe(false)
    await expect(entry.bundle({} as any)).rejects.toBe(bundleError)
    await expect(entry.setupWatcher({} as any)).rejects.toBe(watcherError)
  })
})
