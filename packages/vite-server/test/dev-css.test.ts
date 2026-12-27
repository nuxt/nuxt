import { afterEach, describe, expect, it, vi } from 'vitest'
import type { DevCssModuleNode } from '@nuxt/kit/internal'
import type { Nuxt, NuxtRequestContext } from '@nuxt/schema'
import type { Plugin } from 'vite'

import { setupDevServer } from '../src/dev.ts'
import { DEV_CLIENT_CSS_EVENT, DEV_CLIENT_CSS_SEED, DEV_CLIENT_CSS_SEEDED, connectDevClientCss, getDevClientCss, setDevClientCss } from '../src/runtime/dev-css.ts'
import { createFetchHandler } from '../src/runtime/renderer.ts'
import type { NuxtRenderer } from '../src/runtime/renderer.ts'

/** `latency` delays the messages the server sends, in order. */
function createHotBridge (latency = 0) {
  const clientListeners = new Map<string, Set<(payload: unknown) => void>>()
  const serverListeners = new Map<string, Set<(payload: unknown) => void>>()
  const disposeCallbacks: Array<() => void> = []

  const clientHot = {
    on (event: string, listener: (payload: unknown) => void) {
      let set = clientListeners.get(event)
      if (!set) {
        set = new Set()
        clientListeners.set(event, set)
      }
      set.add(listener)
    },
    off (event: string, listener: (payload: unknown) => void) {
      clientListeners.get(event)?.delete(listener)
    },
    send (event: string, data?: unknown) {
      queueMicrotask(() => {
        for (const listener of serverListeners.get(event) ?? []) {
          listener(data)
        }
      })
    },
    dispose (cb: () => void) {
      disposeCallbacks.push(cb)
    },
  }

  const serverHot = {
    on (event: string, listener: (payload: unknown) => void) {
      let set = serverListeners.get(event)
      if (!set) {
        set = new Set()
        serverListeners.set(event, set)
      }
      set.add(listener)
    },
    send (event: string, data: unknown) {
      const deliver = () => {
        for (const listener of clientListeners.get(event) ?? []) {
          listener(data)
        }
      }
      if (latency) {
        setTimeout(deliver, latency)
      } else {
        deliver()
      }
    },
  }

  return {
    clientHot,
    serverHot,
    listenerCount: (event: string) => clientListeners.get(event)?.size ?? 0,
    dispose () {
      for (const cb of disposeCallbacks.splice(0)) {
        cb()
      }
    },
  }
}

function setupWorkerEnvironment (modules = new Map<string, DevCssModuleNode>(), latency?: number) {
  const bridge = createHotBridge(latency)
  const workerEnv = {
    mode: 'dev' as const,
    config: { consumer: 'server' as const },
    moduleGraph: { urlToModuleMap: modules },
    hot: bridge.serverHot,
    transformRequest: vi.fn(() => Promise.resolve(null)),
  }
  const nuxt = {
    options: {
      rootDir: '/app',
      srcDir: '/app',
      alias: {},
      css: [],
      modulesDir: [],
      _layers: [],
      app: { baseURL: '/' },
      devServer: { errorChannel: '/__nuxt_dev__/error' },
      vite: { plugins: [] },
    },
    hook: () => {},
  } as unknown as Nuxt

  setupDevServer(nuxt, '/app/index.html', '/app/.nuxt/vite-server/server-entry.mjs')
  const plugin = (nuxt.options.vite.plugins as Plugin[]).find(p => p.name === 'nuxt:vite-server:dev-client-css')!
  ;(plugin.configureServer as (server: unknown) => void)({ environments: { worker: workerEnv } })

  const transform = (plugin.transform as { handler: (this: { environment: unknown }, code: string, id: string) => void }).handler

  return {
    bridge,
    modules,
    triggerCssTransform (styleUrl: string, importer: string) {
      modules.set(styleUrl, { importers: new Set([{ id: importer }]) })
      transform.call({ environment: workerEnv }, '', styleUrl)
    },
  }
}

describe('dev client css over the hot channel', () => {
  const bridges: Array<ReturnType<typeof createHotBridge>> = []
  const trackedBridge = () => {
    const bridge = createHotBridge()
    bridges.push(bridge)
    return bridge
  }

  afterEach(() => {
    for (const bridge of bridges.splice(0)) {
      bridge.dispose()
    }
    setDevClientCss(undefined)
    vi.unstubAllGlobals()
    vi.useRealTimers()
  })

  it('supplies seeded and newly transformed styles to a fetch handler invoked without context', async () => {
    const initialStyle = '/app/assets/global.css'
    const pageStyle = '/app/pages/styled.vue?vue&type=style&index=0&lang.css'
    const worker = setupWorkerEnvironment(new Map([
      [initialStyle, { importers: new Set([{ id: '/app/app.vue' }]) }],
    ]))
    bridges.push(worker.bridge)

    vi.stubGlobal('__TEST_DEV__', true)
    vi.stubGlobal('__TEST_HOT__', worker.bridge.clientHot)

    const renderer: NuxtRenderer = {
      fetch: async (event) => {
        const getCss = (event.context as { nuxt?: NuxtRequestContext }).nuxt?.['~getDevClientCss']
        const before = await getCss?.()
        worker.triggerCssTransform(pageStyle, '/app/pages/styled.vue')
        const after = await getCss?.()
        return Response.json({ before, after })
      },
    }

    const fetch = createFetchHandler(renderer, () => ({}))
    const response = await fetch(new Request('http://127.0.0.1/styled'))

    expect(await response.json()).toEqual({
      before: [initialStyle],
      after: [initialStyle, pageStyle],
    })
  })

  it('waits for the styles of a module that is evaluated before they are pushed', async () => {
    const pageStyle = '/app/pages/styled.vue?vue&type=style&index=0&lang.css'
    const worker = setupWorkerEnvironment(new Map(), 20)
    bridges.push(worker.bridge)
    vi.stubGlobal('__TEST_HOT__', worker.bridge.clientHot)

    connectDevClientCss()
    expect(await getDevClientCss()).toEqual([])

    worker.triggerCssTransform(pageStyle, '/app/pages/styled.vue')
    expect(await getDevClientCss()).toEqual([pageStyle])
  })

  it('supplies dev css to error page renders without caller context', async () => {
    const errorStyle = '/app/error.vue?vue&type=style&index=0&lang.css'
    const worker = setupWorkerEnvironment(new Map([
      [errorStyle, { importers: new Set([{ id: '/app/error.vue' }]) }],
    ]))
    bridges.push(worker.bridge)

    vi.stubGlobal('__TEST_DEV__', true)
    vi.stubGlobal('__TEST_HOT__', worker.bridge.clientHot)

    let errorPageCss: string[] | undefined
    const renderer: NuxtRenderer = {
      fetch: async (event) => {
        if (event.url.pathname === '/__nuxt_error') {
          errorPageCss = await (event.context as { nuxt?: NuxtRequestContext }).nuxt?.['~getDevClientCss']?.()
          return new Response('<div id="__nuxt">error</div>', { headers: { 'content-type': 'text/html' } })
        }
        throw new Error('boom')
      },
    }

    const fetch = createFetchHandler(renderer, () => ({}))
    const response = await fetch(new Request('http://127.0.0.1/boom'))

    expect(response.status).toBe(500)
    expect(errorPageCss).toEqual([errorStyle])
  })

  it('detaches the hot listener on dispose and avoids duplicate subscriptions', () => {
    const bridge = trackedBridge()
    vi.stubGlobal('__TEST_HOT__', bridge.clientHot)

    connectDevClientCss()
    connectDevClientCss()
    expect(bridge.listenerCount(DEV_CLIENT_CSS_EVENT)).toBe(1)

    bridge.dispose()
    expect(bridge.listenerCount(DEV_CLIENT_CSS_EVENT)).toBe(0)
  })

  it('bounds the seed wait and accepts css delivered after the timeout', async () => {
    vi.useFakeTimers()
    const bridge = trackedBridge()
    vi.stubGlobal('__TEST_HOT__', bridge.clientHot)

    connectDevClientCss()
    let settled = false
    const pending = Promise.resolve(getDevClientCss()).then((css) => {
      settled = true
      return css
    })

    await vi.advanceTimersByTimeAsync(999)
    expect(settled).toBe(false)
    await vi.advanceTimersByTimeAsync(1)
    expect(await pending).toBeUndefined()
    expect(getDevClientCss()).toBeUndefined()

    const styles = ['/app/pages/styled.vue?vue&type=style&index=0&lang.css']
    bridge.serverHot.send(DEV_CLIENT_CSS_EVENT, styles)
    expect(await getDevClientCss()).toEqual(styles)
  })

  it('isolates the css of separate in-process environment module instances', async () => {
    vi.resetModules()
    const firstBridge = trackedBridge()
    firstBridge.serverHot.on(DEV_CLIENT_CSS_SEED, seed => firstBridge.serverHot.send(DEV_CLIENT_CSS_SEEDED, seed))
    vi.stubGlobal('__TEST_HOT__', firstBridge.clientHot)
    const first = await import('../src/runtime/dev-css.ts')
    first.connectDevClientCss()
    firstBridge.serverHot.send(first.DEV_CLIENT_CSS_EVENT, ['/first.css'])
    expect(await first.getDevClientCss()).toEqual(['/first.css'])

    vi.resetModules()
    const secondBridge = trackedBridge()
    secondBridge.serverHot.on(DEV_CLIENT_CSS_SEED, seed => secondBridge.serverHot.send(DEV_CLIENT_CSS_SEEDED, seed))
    vi.stubGlobal('__TEST_HOT__', secondBridge.clientHot)
    const second = await import('../src/runtime/dev-css.ts')
    second.connectDevClientCss()
    secondBridge.serverHot.send(second.DEV_CLIENT_CSS_EVENT, ['/second.css'])
    expect(await second.getDevClientCss()).toEqual(['/second.css'])
    expect(await first.getDevClientCss()).toEqual(['/first.css'])
  })

  it('prefers the direct getter when set for an in-process runner', async () => {
    const sent: string[] = []
    const bridge = trackedBridge()
    const send = bridge.clientHot.send.bind(bridge.clientHot)
    bridge.clientHot.send = (event: string) => {
      sent.push(event)
      send(event)
    }
    vi.stubGlobal('__TEST_HOT__', bridge.clientHot)

    connectDevClientCss()
    expect(sent).toEqual([DEV_CLIENT_CSS_SEED])

    setDevClientCss(() => ['/app/pages/index.vue?vue&type=style&index=0&lang.css'])
    expect(await getDevClientCss()).toEqual(['/app/pages/index.vue?vue&type=style&index=0&lang.css'])
  })
})
