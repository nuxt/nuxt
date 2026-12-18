// @vitest-environment happy-dom
import { afterEach, describe, expect, it, vi } from 'vitest'
import { effectScope } from 'vue'
import { createMemoryHistory, createRouter } from 'vue-router'
import type { RouteLocationNormalized, RouteRecordRaw, Router } from 'vue-router'
import { createHooks } from 'hookable'

import chunkReloadPlugin from '#app/plugins/chunk-reload.client'
import chunkReloadImmediatePlugin from '#app/plugins/chunk-reload-immediate.client'

const reloadNuxtApp = vi.hoisted(() => vi.fn())
vi.mock('#app/composables/chunk', () => ({ reloadNuxtApp }))

let currentRouter: Router
const middleware: Array<(to: RouteLocationNormalized) => void> = []

vi.mock('#app/nuxt', async (importOriginal) => {
  const actual = await importOriginal<typeof import('#app/nuxt')>()
  return {
    ...actual,
    useRuntimeConfig: () => ({ app: { baseURL: '/' } }),
  }
})

vi.mock('#app/composables/router', () => ({
  useRouter: () => currentRouter,
  addRouteMiddleware: (fn: (to: RouteLocationNormalized) => void) => {
    middleware.push(fn)
  },
}))

const Home = { template: '<div>Home</div>' }

function createDeferred<T = unknown> () {
  let resolve!: (value: T) => void
  let reject!: (reason?: unknown) => void
  const promise = new Promise<T>((res, rej) => {
    resolve = res
    reject = rej
  })
  return { promise, resolve, reject }
}

function createAsyncRoute (path: string) {
  const started = createDeferred<void>()
  const chunk = createDeferred<typeof Home>()
  const route: RouteRecordRaw = {
    path,
    component: () => {
      started.resolve()
      return chunk.promise as any
    },
  }
  return { route, started: started.promise, chunk }
}

async function setupChunkReload (routes: RouteRecordRaw[], beforePlugin?: (router: Router, hooks: ReturnType<typeof createHooks>) => void) {
  middleware.length = 0
  const router = createRouter({
    history: createMemoryHistory(),
    routes: [{ path: '/', component: Home }, ...routes],
  })
  await router.push('/')
  await router.isReady()

  const hooks = createHooks()
  beforePlugin?.(router, hooks)

  currentRouter = router
  const scope = effectScope()
  const nuxtApp = {
    hooks,
    hook: hooks.hook,
    callHook: hooks.callHook,
    get _route () {
      return router.currentRoute.value
    },
    _scope: scope,
  } as any

  scope.run(() => chunkReloadPlugin.setup!(nuxtApp))

  return { router, nuxtApp, scope }
}

async function setupChunkReloadImmediate (routes: RouteRecordRaw[] = [], initialPath = '/current') {
  middleware.length = 0
  const router = createRouter({
    history: createMemoryHistory(),
    routes: [{ path: initialPath, component: Home }, ...routes],
  })
  await router.push(initialPath)
  await router.isReady()

  router.beforeEach((to) => {
    for (const mw of middleware) {
      mw(to)
    }
  })

  currentRouter = router
  const hooks = createHooks()
  const scope = effectScope()
  const nuxtApp = {
    hooks,
    hook: hooks.hook,
    callHook: hooks.callHook,
    get _route () {
      return router.currentRoute.value
    },
    _scope: scope,
  } as any

  scope.run(() => chunkReloadImmediatePlugin.setup!(nuxtApp))

  return { router, nuxtApp, scope }
}

describe('chunk-reload plugin', () => {
  const scopes: Array<{ stop: () => void }> = []

  afterEach(() => {
    for (const scope of scopes.splice(0)) {
      scope.stop()
    }
    vi.restoreAllMocks()
    reloadNuxtApp.mockReset()
  })

  it('reloads at the target path when a route chunk fails to load', async () => {
    const target = createAsyncRoute('/target')
    const { router, nuxtApp, scope } = await setupChunkReload([target.route])
    scopes.push(scope)

    const navigation = router.push('/target').catch(() => {})
    await target.started

    const error = new TypeError('error loading dynamically imported module')
    await nuxtApp.callHook('app:chunkError', { error })
    target.chunk.reject(error)
    await navigation

    expect(reloadNuxtApp).toHaveBeenCalledWith({ path: '/target', persistState: true })
  })

  it('does not reload when beforeunload fires while a route chunk is loading', async () => {
    const target = createAsyncRoute('/target')
    const { router, nuxtApp, scope } = await setupChunkReload([target.route])
    scopes.push(scope)

    const navigation = router.push('/target').catch(() => {})
    await target.started

    window.dispatchEvent(new Event('beforeunload'))
    const error = new TypeError('error loading dynamically imported module')
    await nuxtApp.callHook('app:chunkError', { error })
    target.chunk.reject(error)
    await navigation

    expect(reloadNuxtApp).not.toHaveBeenCalled()
  })

  it('does not reload when pagehide fires while a route chunk is loading', async () => {
    const target = createAsyncRoute('/target')
    const { router, nuxtApp, scope } = await setupChunkReload([target.route])
    scopes.push(scope)

    const navigation = router.push('/target').catch(() => {})
    await target.started

    window.dispatchEvent(new Event('pagehide'))
    const error = new TypeError('error loading dynamically imported module')
    await nuxtApp.callHook('app:chunkError', { error })
    target.chunk.reject(error)
    await navigation

    expect(reloadNuxtApp).not.toHaveBeenCalled()
  })

  it('only registers beforeunload while a navigation is in flight', async () => {
    const addSpy = vi.spyOn(window, 'addEventListener')
    const removeSpy = vi.spyOn(window, 'removeEventListener')
    const { router, scope } = await setupChunkReload([
      { path: '/ok', component: Home },
      { path: '/abort', component: Home, beforeEnter: () => false },
      { path: '/redirect-home', component: Home, beforeEnter: () => '/' },
    ])
    scopes.push(scope)

    const capture = (options: unknown) => typeof options === 'boolean'
      ? options
      : Boolean((options as AddEventListenerOptions | undefined)?.capture)

    const countBeforeUnload = (spy: typeof addSpy) => {
      const calls = spy.mock.calls.filter(([type]) => String(type) === 'beforeunload')
      if (spy === removeSpy) {
        for (const [, listener, options] of calls) {
          expect(addSpy.mock.calls.some(([type, addedListener, addedOptions]) =>
            String(type) === 'beforeunload'
            && addedListener === listener
            && capture(addedOptions) === capture(options),
          )).toBe(true)
        }
      }
      return calls.length
    }

    expect(countBeforeUnload(addSpy)).toBe(0)

    await router.push('/ok')
    expect(countBeforeUnload(addSpy)).toBe(1)
    expect(countBeforeUnload(removeSpy)).toBe(1)

    await router.push('/abort')
    expect(countBeforeUnload(addSpy)).toBe(2)
    expect(countBeforeUnload(removeSpy)).toBe(2)

    await router.push('/')
    await router.push('/redirect-home')
    expect(countBeforeUnload(addSpy)).toBe(4)
    expect(countBeforeUnload(removeSpy)).toBe(4)
  })

  it('recovers and reloads on a subsequent navigation after a cancelled beforeunload', async () => {
    const first = createAsyncRoute('/first')
    const second = createAsyncRoute('/second')
    const { router, nuxtApp, scope } = await setupChunkReload([first.route, second.route])
    scopes.push(scope)

    const nav1 = router.push('/first').catch(() => {})
    await first.started
    window.dispatchEvent(new Event('beforeunload'))
    const err1 = new TypeError('aborted')
    await nuxtApp.callHook('app:chunkError', { error: err1 })
    first.chunk.reject(err1)
    await nav1
    expect(reloadNuxtApp).not.toHaveBeenCalled()

    const nav2 = router.push('/second').catch(() => {})
    await second.started
    const err2 = new TypeError('missing chunk')
    await nuxtApp.callHook('app:chunkError', { error: err2 })
    second.chunk.reject(err2)
    await nav2
    expect(reloadNuxtApp).toHaveBeenCalledWith({ path: '/second', persistState: true })
  })

  it('resets leaving state on bfcache restore and ignores non-persisted pageshow', async () => {
    const first = createAsyncRoute('/first')
    const second = createAsyncRoute('/second')
    const { router, nuxtApp, scope } = await setupChunkReload([first.route, second.route])
    scopes.push(scope)

    const nav1 = router.push('/first').catch(() => {})
    await first.started
    window.dispatchEvent(new Event('beforeunload'))
    window.dispatchEvent(Object.assign(new Event('pageshow'), { persisted: false }))
    const err1 = new TypeError('aborted')
    await nuxtApp.callHook('app:chunkError', { error: err1 })
    first.chunk.reject(err1)
    await nav1
    expect(reloadNuxtApp).not.toHaveBeenCalled()

    const nav2 = router.push('/second').catch(() => {})
    await second.started
    window.dispatchEvent(new Event('beforeunload'))
    window.dispatchEvent(Object.assign(new Event('pageshow'), { persisted: true }))
    const err2 = new TypeError('missing chunk')
    await nuxtApp.callHook('app:chunkError', { error: err2 })
    second.chunk.reject(err2)
    await nav2
    expect(reloadNuxtApp).toHaveBeenCalledWith({ path: '/second', persistState: true })
  })

  it('does not reload on app:manifest:update when beforeunload fired during navigation', async () => {
    const target = createAsyncRoute('/target')
    const { router, nuxtApp, scope } = await setupChunkReload([target.route])
    scopes.push(scope)

    await nuxtApp.callHook('app:manifest:update')
    const navigation = router.push('/target')
    await target.started

    window.dispatchEvent(new Event('beforeunload'))
    target.chunk.resolve(Home)
    await navigation

    expect(reloadNuxtApp).not.toHaveBeenCalled()
  })

  it('does not reload for a superseded navigation whose chunk rejects after a newer navigation completed', async () => {
    const slow = createAsyncRoute('/slow')
    const { router, nuxtApp, scope } = await setupChunkReload([
      slow.route,
      { path: '/fast', component: Home },
    ])
    scopes.push(scope)

    const slowNav = router.push('/slow').catch(() => {})
    await slow.started

    await router.push('/fast')

    const error = new TypeError('aborted stale chunk')
    await nuxtApp.callHook('app:chunkError', { error })
    slow.chunk.reject(error)
    await slowNav

    expect(reloadNuxtApp).not.toHaveBeenCalled()
  })

  it('keeps tracking beforeunload for a newer navigation when an earlier navigation aborts', async () => {
    const abortGuardStarted = createDeferred<void>()
    const abortGuard = createDeferred<boolean>()
    const target = createAsyncRoute('/target')
    const { router, nuxtApp, scope } = await setupChunkReload([
      {
        path: '/aborted',
        component: Home,
        beforeEnter: () => {
          abortGuardStarted.resolve()
          return abortGuard.promise
        },
      },
      target.route,
    ])
    scopes.push(scope)

    await nuxtApp.callHook('app:manifest:update')
    const nav1 = router.push('/aborted')
    await abortGuardStarted.promise

    const nav2 = router.push('/target')
    await target.started

    abortGuard.resolve(false)
    await nav1

    window.dispatchEvent(new Event('beforeunload'))
    target.chunk.resolve(Home)
    await nav2

    expect(reloadNuxtApp).not.toHaveBeenCalled()
  })

  it('still reloads a newer navigation on chunk error after an earlier navigation aborts', async () => {
    const abortGuardStarted = createDeferred<void>()
    const abortGuard = createDeferred<boolean>()
    const target = createAsyncRoute('/target')
    const { router, nuxtApp, scope } = await setupChunkReload([
      {
        path: '/aborted',
        component: Home,
        beforeEnter: () => {
          abortGuardStarted.resolve()
          return abortGuard.promise
        },
      },
      target.route,
    ])
    scopes.push(scope)

    const nav1 = router.push('/aborted')
    await abortGuardStarted.promise

    const nav2 = router.push('/target').catch(() => {})
    await target.started

    abortGuard.resolve(false)
    await nav1

    const error = new TypeError('missing chunk')
    await nuxtApp.callHook('app:chunkError', { error })
    target.chunk.reject(error)
    await nav2

    expect(reloadNuxtApp).toHaveBeenCalledWith({ path: '/target', persistState: true })
  })

  it('reloads a newer navigation when an older navigation resolves async global middleware out of order', async () => {
    const middlewareStarted = createDeferred<void>()
    const middlewareDone = createDeferred<void>()
    const targetB = createAsyncRoute('/b')
    const { router, nuxtApp, scope } = await setupChunkReload(
      [
        { path: '/a', component: Home },
        targetB.route,
      ],
      (r) => {
        r.beforeEach(async (to) => {
          if (to.path === '/a') {
            middlewareStarted.resolve()
            await middlewareDone.promise
          }
        })
      },
    )
    scopes.push(scope)

    const navA = router.push('/a')
    await middlewareStarted.promise

    const navB = router.push('/b').catch(() => {})
    await targetB.started

    middlewareDone.resolve()
    await navA

    const error = new TypeError('missing chunk')
    await nuxtApp.callHook('app:chunkError', { error })
    targetB.chunk.reject(error)
    await navB

    expect(reloadNuxtApp).toHaveBeenCalledWith({ path: '/b', persistState: true })
  })

  it('keeps beforeunload active for a newer navigation when an older navigation resolves async global middleware out of order', async () => {
    const middlewareStarted = createDeferred<void>()
    const middlewareDone = createDeferred<void>()
    const targetB = createAsyncRoute('/b')
    const { router, nuxtApp, scope } = await setupChunkReload(
      [
        { path: '/a', component: Home },
        targetB.route,
      ],
      (r) => {
        r.beforeEach(async (to) => {
          if (to.path === '/a') {
            middlewareStarted.resolve()
            await middlewareDone.promise
          }
        })
      },
    )
    scopes.push(scope)

    await nuxtApp.callHook('app:manifest:update')
    const navA = router.push('/a')
    await middlewareStarted.promise

    const navB = router.push('/b')
    await targetB.started

    window.dispatchEvent(new Event('beforeunload'))
    middlewareDone.resolve()
    await navA

    targetB.chunk.resolve(Home)
    await navB

    expect(reloadNuxtApp).not.toHaveBeenCalled()
  })

  it('reloads when a subsequent navigation fails while loading middleware after a cancelled beforeunload', async () => {
    const first = createAsyncRoute('/first')
    const { router, nuxtApp, scope } = await setupChunkReload(
      [
        first.route,
        { path: '/middleware-fail', component: Home },
      ],
      (r, hooks) => {
        r.beforeEach(async (to) => {
          if (to.path === '/middleware-fail') {
            const error = new TypeError('missing middleware chunk')
            await hooks.callHook('app:chunkError', { error })
            throw error
          }
        })
      },
    )
    scopes.push(scope)

    const nav1 = router.push('/first').catch(() => {})
    await first.started
    window.dispatchEvent(new Event('beforeunload'))
    const err1 = new TypeError('aborted')
    await nuxtApp.callHook('app:chunkError', { error: err1 })
    first.chunk.reject(err1)
    await nav1
    expect(reloadNuxtApp).not.toHaveBeenCalled()

    await router.push('/middleware-fail').catch(() => {})
    expect(reloadNuxtApp).toHaveBeenCalledWith({ path: '/middleware-fail', persistState: true })
  })

  it('does not reload when a late named middleware chunk fails after an earlier navigation settled during departure', async () => {
    const targetA = createAsyncRoute('/a')
    const namedMiddlewareStarted = createDeferred<void>()
    const namedMiddlewareChunk = createDeferred<void>()
    const { router, nuxtApp, scope } = await setupChunkReload(
      [
        targetA.route,
        { path: '/b', component: Home },
      ],
      (r) => {
        r.beforeEach(async (to) => {
          for (const mw of middleware) {
            mw(to)
          }
          if (to.path === '/b') {
            namedMiddlewareStarted.resolve()
            await namedMiddlewareChunk.promise
          }
        })
      },
    )
    scopes.push(scope)

    const navA = router.push('/a').catch(() => {})
    await targetA.started

    const navB = router.push('/b').catch(() => {})
    await namedMiddlewareStarted.promise

    window.dispatchEvent(new Event('beforeunload'))

    const errA = new TypeError('aborted chunk A')
    await nuxtApp.callHook('app:chunkError', { error: errA })
    targetA.chunk.reject(errA)
    await navA

    const errB = new TypeError('aborted middleware B')
    await nuxtApp.callHook('app:chunkError', { error: errB })
    namedMiddlewareChunk.reject(errB)
    await navB

    expect(reloadNuxtApp).not.toHaveBeenCalled()
  })
})

describe('chunk-reload-immediate plugin', () => {
  const scopes: Array<{ stop: () => void }> = []

  afterEach(() => {
    for (const scope of scopes.splice(0)) {
      scope.stop()
    }
    vi.restoreAllMocks()
    reloadNuxtApp.mockReset()
  })

  it('reloads immediately on app:chunkError', async () => {
    const { nuxtApp, scope } = await setupChunkReloadImmediate()
    scopes.push(scope)

    await nuxtApp.callHook('app:chunkError', { error: new Error('failed') })

    expect(reloadNuxtApp).toHaveBeenCalledWith({ path: '/current', persistState: true })
  })

  it('does not reload on app:chunkError or app:manifest:update after beforeunload', async () => {
    const { nuxtApp, scope } = await setupChunkReloadImmediate()
    scopes.push(scope)

    window.dispatchEvent(new Event('beforeunload'))
    await nuxtApp.callHook('app:chunkError', { error: new Error('aborted') })
    await nuxtApp.callHook('app:manifest:update')

    expect(reloadNuxtApp).not.toHaveBeenCalled()
  })

  it('does not reload on app:chunkError after pagehide', async () => {
    const { nuxtApp, scope } = await setupChunkReloadImmediate()
    scopes.push(scope)

    window.dispatchEvent(new Event('pagehide'))
    await nuxtApp.callHook('app:chunkError', { error: new Error('aborted') })

    expect(reloadNuxtApp).not.toHaveBeenCalled()
  })

  it('resets leaving state on persisted pageshow and on route navigation', async () => {
    const { router, nuxtApp, scope } = await setupChunkReloadImmediate([
      { path: '/next', component: Home },
    ])
    scopes.push(scope)

    window.dispatchEvent(new Event('beforeunload'))
    window.dispatchEvent(Object.assign(new Event('pageshow'), { persisted: false }))
    await nuxtApp.callHook('app:chunkError', { error: new Error('aborted') })
    expect(reloadNuxtApp).not.toHaveBeenCalled()

    window.dispatchEvent(Object.assign(new Event('pageshow'), { persisted: true }))
    await nuxtApp.callHook('app:chunkError', { error: new Error('failed') })
    expect(reloadNuxtApp).toHaveBeenCalledTimes(1)

    window.dispatchEvent(new Event('beforeunload'))
    await router.push('/next')
    await nuxtApp.callHook('app:chunkError', { error: new Error('failed again') })
    expect(reloadNuxtApp).toHaveBeenNthCalledWith(2, { path: '/next', persistState: true })
  })

  it('replays a deferred app:manifest:update only when a navigation resolves or on bfcache restore', async () => {
    const { router, nuxtApp, scope } = await setupChunkReloadImmediate([
      { path: '/blocked', component: Home, beforeEnter: () => false },
      { path: '/admin', component: Home, beforeEnter: () => '/login' },
      { path: '/login', component: Home },
    ])
    scopes.push(scope)

    window.dispatchEvent(new Event('beforeunload'))
    await nuxtApp.callHook('app:manifest:update')
    expect(reloadNuxtApp).not.toHaveBeenCalled()

    await router.push('/blocked')
    expect(reloadNuxtApp).not.toHaveBeenCalled()

    await router.push('/admin')
    expect(reloadNuxtApp).toHaveBeenCalledWith({ path: '/login', persistState: true })

    reloadNuxtApp.mockReset()
    window.dispatchEvent(new Event('beforeunload'))
    await nuxtApp.callHook('app:manifest:update')
    expect(reloadNuxtApp).not.toHaveBeenCalled()

    window.dispatchEvent(Object.assign(new Event('pageshow'), { persisted: true }))
    expect(reloadNuxtApp).toHaveBeenCalledWith({ path: '/login', persistState: true })
  })
})
