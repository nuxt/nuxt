// @vitest-environment happy-dom
import { afterEach, describe, expect, it, vi } from 'vitest'
import { effectScope } from 'vue'
import { createHooks } from 'hookable'

import chunkReloadCrawlerPlugin from '#app/plugins/chunk-reload-crawler.client'

const reloadNuxtApp = vi.hoisted(() => vi.fn())
vi.mock('#app/composables/chunk', () => ({ reloadNuxtApp }))

const GOOGLEBOT = 'Mozilla/5.0 (compatible; Googlebot/2.1; +http://www.google.com/bot.html)'
const CHROME = 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36'

function setUserAgent (userAgent: string) {
  Object.defineProperty(navigator, 'userAgent', { value: userAgent, configurable: true })
}

const scopes: Array<{ stop: () => void }> = []

function setupPlugin () {
  const hooks = createHooks()
  const scope = effectScope()
  scopes.push(scope)
  const nuxtApp = { hooks, hook: hooks.hook, callHook: hooks.callHook, _scope: scope } as any
  scope.run(() => chunkReloadCrawlerPlugin.setup!(nuxtApp))
  return nuxtApp
}

describe('chunk-reload-crawler plugin', () => {
  afterEach(() => {
    for (const scope of scopes.splice(0)) {
      scope.stop()
    }
    vi.restoreAllMocks()
    reloadNuxtApp.mockReset()
  })

  it('reloads for a bot when a chunk fails during hydration', async () => {
    setUserAgent(GOOGLEBOT)
    const nuxtApp = setupPlugin()

    await nuxtApp.callHook('app:chunkError', { error: new Error('failed to load chunk') })

    expect(reloadNuxtApp).toHaveBeenCalledWith()
  })

  it('does not reload for a bot once hydration has resolved', async () => {
    setUserAgent(GOOGLEBOT)
    const addSpy = vi.spyOn(window, 'addEventListener')
    const removeSpy = vi.spyOn(window, 'removeEventListener')
    const nuxtApp = setupPlugin()
    await nuxtApp.callHook('app:suspense:resolve')

    await nuxtApp.callHook('app:chunkError', { error: new Error('failed to load chunk') })

    expect(reloadNuxtApp).not.toHaveBeenCalled()
    const added = addSpy.mock.calls.filter(([type]) => String(type) === 'beforeunload')
    const removed = removeSpy.mock.calls.filter(([type]) => String(type) === 'beforeunload')
    expect(added).toHaveLength(1)
    expect(removed).toHaveLength(1)
    expect(removed[0]![1]).toBe(added[0]![1])
  })

  it('does not reload for a bot when the page is unloading during hydration', async () => {
    setUserAgent(GOOGLEBOT)
    const nuxtApp = setupPlugin()

    window.dispatchEvent(new Event('beforeunload'))
    await nuxtApp.callHook('app:chunkError', { error: new Error('aborted chunk') })

    expect(reloadNuxtApp).not.toHaveBeenCalled()
  })

  it('does not reload or attach unload listeners for a regular user agent', async () => {
    setUserAgent(CHROME)
    const addSpy = vi.spyOn(window, 'addEventListener')
    const nuxtApp = setupPlugin()

    await nuxtApp.callHook('app:chunkError', { error: new Error('failed to load chunk') })

    expect(reloadNuxtApp).not.toHaveBeenCalled()
    expect(addSpy).not.toHaveBeenCalled()
  })
})
