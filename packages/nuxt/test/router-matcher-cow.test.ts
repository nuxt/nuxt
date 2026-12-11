import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { RouteRecordRaw, Router } from 'vue-router'

const createRouterMatcherSpy = vi.fn<typeof import('vue-router')['createRouterMatcher']>()

const state = vi.hoisted(() => ({
  routes: [] as RouteRecordRaw[],
  routerOptions: {} as { routes?: (routes: readonly RouteRecordRaw[]) => RouteRecordRaw[] },
  staticRoutes: false,
}))

vi.mock('vue-router', async (importOriginal) => {
  const actual = await importOriginal<typeof import('vue-router')>()
  createRouterMatcherSpy.mockImplementation((...args) => actual.createRouterMatcher(...args))
  return {
    ...actual,
    createRouterMatcher: (...args: Parameters<typeof actual.createRouterMatcher>) => createRouterMatcherSpy(...args),
  }
})

vi.mock('#build/routes', () => ({
  get default () { return state.routes },
  handleHotUpdate: vi.fn(),
}))

vi.mock('#build/router.options.mjs', () => ({
  get default () { return state.routerOptions },
  hashMode: false,
}))

vi.mock('#build/nuxt.config.mjs', () => ({
  serverPathFallback: false,
  get staticRoutes () { return state.staticRoutes },
  tracingChannelNuxt: false,
}))

vi.mock('#app/composables/error', () => ({
  _showErrorUnlessCrawler: vi.fn(),
  clearError: vi.fn(),
  createError: (err: unknown) => err,
  createErrorFromThrown: (err: unknown) => err,
  isNuxtError: () => false,
  showError: vi.fn(),
  useError: () => ({ value: undefined }),
}))

vi.mock('#app/composables/manifest', () => ({
  getRouteRules: () => ({}),
}))

vi.mock('#app/composables/router', () => ({
  navigateTo: vi.fn(),
}))

const StubPage = { render: () => null }

function createMockNuxtApp (url = '/') {
  return {
    vueApp: {
      use: vi.fn(),
      config: { globalProperties: {} },
    },
    ssrContext: { url },
    payload: { state: {} },
    isHydrating: false,
    callHook: vi.fn(),
    hooks: { hookOnce: vi.fn() },
    runWithContext: <T>(fn: () => T) => fn(),
  }
}

async function setupRouterPlugin (url = '/'): Promise<Router> {
  const { default: plugin } = await import('../src/pages/runtime/plugins/router')
  const result = await plugin(createMockNuxtApp(url) as never)
  return (result as { provide: { router: Router } }).provide.router
}

describe('SSR copy-on-write router matcher', () => {
  beforeEach(() => {
    vi.resetModules()
    createRouterMatcherSpy.mockClear()
    vi.stubGlobal('__TEST_SERVER__', true)
    state.staticRoutes = false
    state.routerOptions = {}
    state.routes = [
      { name: 'index', path: '/', component: StubPage },
      { name: 'about', path: '/about', component: StubPage },
      {
        name: 'parent',
        path: '/parent',
        component: StubPage,
        children: [{ name: 'parent-default', path: '', component: StubPage }],
      },
    ]
  })

  afterEach(() => {
    vi.unstubAllGlobals()
  })

  it('shares the underlying matcher across SSR requests that do not mutate routes', async () => {
    const router1 = await setupRouterPlugin('/')
    const router2 = await setupRouterPlugin('/about')

    expect(createRouterMatcherSpy).toHaveBeenCalledTimes(1)
    expect(router1.currentRoute.value.name).toBe('index')
    expect(router2.currentRoute.value.name).toBe('about')
    expect(router1.resolve('/about').name).toBe('about')
    expect(router2.resolve('/').name).toBe('index')
  })

  it('isolates router.addRoute() per request and supports its unregister callback', async () => {
    const router1 = await setupRouterPlugin('/')
    expect(createRouterMatcherSpy).toHaveBeenCalledTimes(1)

    const removeDynamic = router1.addRoute({ name: 'dynamic', path: '/dynamic', component: StubPage })
    expect(createRouterMatcherSpy).toHaveBeenCalledTimes(2)
    expect(router1.hasRoute('dynamic')).toBe(true)
    expect(router1.resolve('/dynamic').name).toBe('dynamic')

    const router2 = await setupRouterPlugin('/dynamic')
    expect(createRouterMatcherSpy).toHaveBeenCalledTimes(2)
    expect(router2.hasRoute('dynamic')).toBe(false)
    expect(router2.resolve('/dynamic').matched).toHaveLength(0)

    removeDynamic()
    expect(router1.hasRoute('dynamic')).toBe(false)
    expect(router1.hasRoute('about')).toBe(true)
  })

  it('isolates router.addRoute(parentName, child) without mutating the shared parent matcher', async () => {
    const router1 = await setupRouterPlugin('/parent')
    expect(createRouterMatcherSpy).toHaveBeenCalledTimes(1)

    router1.addRoute('parent', { name: 'parent-child', path: 'child', component: StubPage })
    expect(createRouterMatcherSpy).toHaveBeenCalledTimes(2)
    expect(router1.hasRoute('parent-child')).toBe(true)
    expect(router1.resolve('/parent/child').matched.map(r => r.name)).toEqual(['parent', 'parent-child'])

    const router2 = await setupRouterPlugin('/parent')
    expect(createRouterMatcherSpy).toHaveBeenCalledTimes(2)
    expect(router2.hasRoute('parent-child')).toBe(false)
    expect(router2.resolve('/parent/child').matched).toHaveLength(0)

    const router3 = await setupRouterPlugin('/parent')
    router3.removeRoute('parent')
    expect(router3.hasRoute('parent')).toBe(false)
    expect(router3.hasRoute('parent-default')).toBe(false)
    expect(router2.hasRoute('parent')).toBe(true)
  })

  it('isolates router.removeRoute() per request', async () => {
    const router1 = await setupRouterPlugin('/')
    expect(createRouterMatcherSpy).toHaveBeenCalledTimes(1)

    router1.removeRoute('about')
    expect(createRouterMatcherSpy).toHaveBeenCalledTimes(2)
    expect(router1.hasRoute('about')).toBe(false)
    expect(router1.resolve('/about').matched).toHaveLength(0)

    const router2 = await setupRouterPlugin('/about')
    expect(createRouterMatcherSpy).toHaveBeenCalledTimes(2)
    expect(router2.hasRoute('about')).toBe(true)
    expect(router2.resolve('/about').name).toBe('about')
  })

  it('preserves matched record identity across first write so forced replace does not re-run beforeEnter', async () => {
    const beforeEnter = vi.fn()
    state.routes[0] = { name: 'index', path: '/', component: StubPage, beforeEnter }

    const router1 = await setupRouterPlugin('/')
    expect(beforeEnter).toHaveBeenCalledTimes(1)

    router1.addRoute({ name: 'dynamic', path: '/dynamic', component: StubPage })
    await router1.replace({ path: router1.currentRoute.value.fullPath, force: true })
    expect(beforeEnter).toHaveBeenCalledTimes(1)
  })

  it('isolates router.clearRoutes() per request and allows adding routes afterwards', async () => {
    const router1 = await setupRouterPlugin('/')
    expect(createRouterMatcherSpy).toHaveBeenCalledTimes(1)

    router1.clearRoutes()
    expect(createRouterMatcherSpy).toHaveBeenCalledTimes(2)
    expect(router1.getRoutes()).toHaveLength(0)
    expect(router1.resolve('/').matched).toHaveLength(0)

    router1.addRoute({ name: 'fresh', path: '/fresh', component: StubPage })
    expect(router1.resolve('/fresh').name).toBe('fresh')

    const router2 = await setupRouterPlugin('/')
    expect(createRouterMatcherSpy).toHaveBeenCalledTimes(2)
    expect(router2.hasRoute('index')).toBe(true)
    expect(router2.hasRoute('about')).toBe(true)
    expect(router2.hasRoute('fresh')).toBe(false)
  })

  it('does not share matchers when routerOptions.routes mutates the routes array in place', async () => {
    let call = 0
    const mutableRoutes: RouteRecordRaw[] = [{ name: 'index', path: '/', component: StubPage }]
    state.routerOptions = {
      routes: () => {
        mutableRoutes[0]!.path = `/req-${++call}`
        return mutableRoutes
      },
    }

    const router1 = await setupRouterPlugin('/req-1')
    const router2 = await setupRouterPlugin('/req-2')

    expect(createRouterMatcherSpy).not.toHaveBeenCalled()
    expect(router1.currentRoute.value.name).toBe('index')
    expect(router2.currentRoute.value.name).toBe('index')
    expect(router2.resolve('/req-2').name).toBe('index')
    expect(router2.resolve('/req-1').matched).toHaveLength(0)
  })

  it('does not retain beforeRouteEnter callbacks on shared records across SSR requests', async () => {
    const GuardedPage = {
      render: () => null,
      beforeRouteEnter (_to: unknown, _from: unknown, next: (cb: () => void) => void) {
        next(() => {})
      },
    }
    state.routes[0] = { name: 'index', path: '/', component: GuardedPage }

    const router1 = await setupRouterPlugin('/')
    expect(Object.keys(router1.currentRoute.value.matched[0]!.enterCallbacks)).toHaveLength(0)
  })
})
