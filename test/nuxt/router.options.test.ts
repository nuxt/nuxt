/// <reference path="../fixtures/basic/.nuxt/nuxt.d.ts" />

import { afterAll, beforeAll, beforeEach, describe, expect, it, onTestFinished, vi } from 'vitest'

import { mountSuspended } from '@nuxt/test-utils/runtime'
import type { VueWrapper } from '@vue/test-utils'
import { flushPromises } from '@vue/test-utils'
import { NuxtLayout, NuxtPage } from '#components'
import layouts from '#build/layouts.mjs'
import { addRoute, removeRoute } from './utils/routes'
import { useScrollRestoration } from 'vue-router/experimental'

describe('scroll restoration with global transition', () => {
  let router: ReturnType<typeof useRouter>
  let nuxtApp: ReturnType<typeof useNuxtApp>

  let wrapper: VueWrapper<unknown>
  let scrollTo: ReturnType<typeof vi.spyOn>
  const cleanups: Array<() => void> = []

  const pageTransitionFinish = vi.fn()
  const pageLoadingEnd = vi.fn()

  async function completeNavigation () {
    await flushPromises()

    // Ensure everything is settled
    await expect.poll(() => pageTransitionFinish.mock.calls.length).toBeGreaterThan(0)
    await expect.poll(() => pageLoadingEnd.mock.calls.length).toBeGreaterThan(0)

    expect(pageTransitionFinish).toHaveBeenCalled()
    expect(pageLoadingEnd).toHaveBeenCalled()
  }

  beforeAll(async () => {
    router = useRouter()
    nuxtApp = useNuxtApp()

    addRoute({
      name: 'transitions',
      path: '/transitions',
      component: NestedPageParent,
      children: [{ path: 'async', component: AsyncComponent }, { path: 'sync', component: SyncComponent }],
    })

    cleanups.push(nuxtApp.hook('page:transition:finish', pageTransitionFinish))
    cleanups.push(nuxtApp.hook('page:loading:end', pageLoadingEnd))

    wrapper = await mountSuspended(defineComponent({
      setup: () => () => h(NuxtPage, {
        transition: {
          name: 'fade',
          mode: 'out-in',
          duration: 10,
        },
      }),
    }), { global: { stubs: { transition: false } } })
    await flushPromises()
  })

  beforeEach(async () => {
    const hasLeaveTransition = router.currentRoute.value.path !== '/'
    vi.clearAllMocks()
    await navigateTo('/')
    await flushPromises()
    if (hasLeaveTransition) {
      await expect.poll(() => pageTransitionFinish.mock.calls.length).toBeGreaterThan(0)
    }
    vi.clearAllMocks()
    scrollTo = vi.spyOn(globalThis, 'scrollTo').mockImplementation(() => { })
  })

  afterAll(() => {
    removeRoute('transitions')
    wrapper.unmount()
    for (const cleanup of cleanups) {
      cleanup()
    }
  })

  it('should not trigger scrollTo when trailing slash is added/removed', async () => {
    await navigateTo('/about')
    await completeNavigation()

    await expect.poll(() => scrollTo.mock.calls.length).toBeGreaterThan(0)
    vi.clearAllMocks()

    await navigateTo('/about/')
    await completeNavigation()

    expect(scrollTo).not.toHaveBeenCalled()
  })

  it('should call scrollTo after page transition is finished with async component', async () => {
    await navigateTo('/transitions/async')
    await completeNavigation()

    await expect.poll(() => scrollTo.mock.calls.length).toBeGreaterThan(0)
    expect(pageTransitionFinish).toHaveBeenCalledBefore(scrollTo)
  })

  it('should call scrollTo after page transition is finished with sync component', async () => {
    await navigateTo('/transitions/sync')
    await completeNavigation()

    await expect.poll(() => scrollTo.mock.calls.length).toBeGreaterThan(0)
    expect(pageTransitionFinish).toHaveBeenCalledBefore(scrollTo)
  })

  it('should set _transitionPromise at page:start and clean up after transition finishes with async component', async () => {
    let transitionPromiseAtStart: Promise<void> | undefined

    const pageStartSpy = vi.fn(() => {
      transitionPromiseAtStart = nuxtApp['~transitionPromise']
    })

    cleanups.push(nuxtApp.hook('page:start', pageStartSpy))

    await navigateTo('/transitions/async')

    // Ensure everything is settled
    await expect.poll(() => pageTransitionFinish.mock.calls.length).toBeGreaterThan(0)

    // Verify _transitionPromise exists at page:start
    expect(transitionPromiseAtStart).toBeInstanceOf(Promise)
    // Verify _transitionPromise is cleaned up after transition finishes
    expect(nuxtApp['~transitionPromise']).toBeUndefined()
    expect(nuxtApp['~transitionFinish']).toBeUndefined()
    expect(pageStartSpy).toHaveBeenCalled()
    expect(pageLoadingEnd).toHaveBeenCalled()
    await expect.poll(() => scrollTo.mock.calls.length).toBeGreaterThan(0)
    expect(pageTransitionFinish).toHaveBeenCalledBefore(scrollTo)
  })

  it('should set _transitionPromise at page:start and clean up after transition finishes with sync component', async () => {
    let transitionPromiseAtStart: Promise<void> | undefined

    const pageStartSpy = vi.fn(() => {
      transitionPromiseAtStart = nuxtApp['~transitionPromise']
    })

    cleanups.push(nuxtApp.hook('page:start', pageStartSpy))

    await navigateTo('/transitions/sync')

    // Ensure everything is settled
    await expect.poll(() => pageTransitionFinish.mock.calls.length).toBeGreaterThan(0)

    // Verify _transitionPromise exists at page:start
    expect(transitionPromiseAtStart).toBeInstanceOf(Promise)
    // Verify _transitionPromise is cleaned up after transition finishes
    expect(nuxtApp['~transitionPromise']).toBeUndefined()
    expect(nuxtApp['~transitionFinish']).toBeUndefined()
    // Verify pageLoadingEnd and scrollTo are also called
    expect(pageStartSpy).toHaveBeenCalled()
    expect(pageLoadingEnd).toHaveBeenCalled()
    await expect.poll(() => scrollTo.mock.calls.length).toBeGreaterThan(0)
    expect(pageTransitionFinish).toHaveBeenCalledBefore(scrollTo)
  })
})

describe('scroll restoration with cross-layout transitions (#34196)', () => {
  let nuxtApp: ReturnType<typeof useNuxtApp>

  let wrapper: VueWrapper<unknown>
  let scrollTo: ReturnType<typeof vi.spyOn>
  const cleanups: Array<() => void> = []

  const pageLoadingEnd = vi.fn()
  const layoutAfterLeave = vi.fn()
  const addedLayouts = ['scroll-layout-a', 'scroll-layout-b']

  beforeAll(async () => {
    nuxtApp = useNuxtApp()

    // Register test layouts
    for (const layout of addedLayouts) {
      layouts[layout] = defineComponent({
        setup (_, ctx) {
          return () => h('div', { class: layout }, ctx.slots.default?.())
        },
      })
    }

    // Register routes with different layouts and a layout transition.
    // The onAfterLeave spy lets us observe when the transition animation finishes.
    const layoutTransition = {
      name: 'layout',
      mode: 'out-in' as const,
      duration: 10,
      onAfterLeave: () => layoutAfterLeave(),
    }

    addRoute({
      name: 'scroll-layout-a',
      path: '/scroll-layout-a',
      meta: {
        // @ts-expect-error dynamically-added layout
        layout: 'scroll-layout-a',
        layoutTransition,
      },
      component: defineComponent({ setup: () => () => h('div', 'Page A') }),
    })

    addRoute({
      name: 'scroll-layout-b',
      path: '/scroll-layout-b',
      meta: {
        // @ts-expect-error dynamically-added layout
        layout: 'scroll-layout-b',
        layoutTransition,
      },
      component: defineComponent({ setup: () => () => h('div', 'Page B') }),
    })

    cleanups.push(nuxtApp.hook('page:loading:end', pageLoadingEnd))

    wrapper = await mountSuspended(defineComponent({
      setup: () => () => h(NuxtLayout, null, {
        default: () => h(NuxtPage),
      }),
    }), { global: { stubs: { transition: false } } })
    await flushPromises()
  })

  beforeEach(async () => {
    await navigateTo('/')
    await flushPromises()
    vi.clearAllMocks()
    scrollTo = vi.spyOn(globalThis, 'scrollTo').mockImplementation(() => { })
  })

  afterAll(() => {
    removeRoute('scroll-layout-a')
    removeRoute('scroll-layout-b')
    for (const layout of addedLayouts) {
      delete layouts[layout]
    }
    wrapper.unmount()
    for (const cleanup of cleanups) {
      cleanup()
    }
  })

  it('should not scrollTo before the layout transition finishes on cross-layout navigation', async () => {
    // Navigate to first layout to establish a "previous" layout
    await navigateTo('/scroll-layout-a')
    await flushPromises()
    await expect.poll(() => pageLoadingEnd.mock.calls.length).toBeGreaterThan(0)

    // Wait for everything from first navigation to fully settle
    await expect.poll(() => scrollTo.mock.calls.length).toBeGreaterThan(0)
    vi.clearAllMocks()

    // Navigate to a different layout (triggers a layout transition)
    await navigateTo('/scroll-layout-b')
    await flushPromises()

    // Wait for all events to settle
    await expect.poll(() => layoutAfterLeave.mock.calls.length).toBeGreaterThan(0)
    await expect.poll(() => scrollTo.mock.calls.length).toBeGreaterThan(0)

    // scrollTo should fire AFTER the layout transition finishes (onAfterLeave),
    // not immediately when page:loading:end fires.
    expect(layoutAfterLeave).toHaveBeenCalledBefore(scrollTo)
  })
})

describe('scroll restoration with scrollToTop and fixed page key', () => {
  let router: ReturnType<typeof useRouter>
  let nuxtApp: ReturnType<typeof useNuxtApp>

  let wrapper: VueWrapper<unknown>
  const cleanups: Array<() => void> = []

  const pageLoadingEnd = vi.fn()

  const FixedKeyPage = defineComponent({ setup: () => () => h('div', 'Fixed key page') })

  beforeAll(async () => {
    router = useRouter()
    nuxtApp = useNuxtApp()

    cleanups.push(addRoute({
      name: 'fixed-key-scroll-top',
      path: '/fixed-key-scroll-top/:id',
      meta: { key: 'fixed-key-scroll-top', scrollToTop: true },
      component: FixedKeyPage,
    }))

    cleanups.push(addRoute({
      name: 'fixed-key-no-scroll-top',
      path: '/fixed-key-no-scroll-top/:id',
      meta: { key: 'fixed-key-no-scroll-top', scrollToTop: false },
      component: FixedKeyPage,
    }))

    cleanups.push(nuxtApp.hook('page:loading:end', pageLoadingEnd))

    wrapper = await mountSuspended(defineComponent({
      setup: () => () => h(NuxtPage),
    }))
    await flushPromises()
  })

  beforeEach(() => {
    vi.restoreAllMocks()
    vi.clearAllMocks()
  })

  afterAll(() => {
    wrapper.unmount()
    for (const cleanup of cleanups) {
      cleanup()
    }
  })

  it.each(['push', 'replace'] as const)('should not scroll to top on router.%s when page key is unchanged and scrollToTop is false', async (method) => {
    await navigateTo('/fixed-key-no-scroll-top/1')
    await flushPromises()
    await expect.poll(() => pageLoadingEnd.mock.calls.length).toBeGreaterThan(0)
    vi.clearAllMocks()
    scrollToY(500)

    await router[method]('/fixed-key-no-scroll-top/2')
    await flushPromises()
    await expect.poll(() => pageLoadingEnd.mock.calls.length).toBeGreaterThan(0)
    await sleep(20)

    expect(window.scrollY).toBe(500)
  })

  // https://github.com/nuxt/nuxt/issues/31654
  it.each(['push', 'replace'] as const)('should scroll to top on router.%s when page key is unchanged but scrollToTop is true', async (method) => {
    await navigateTo('/fixed-key-scroll-top/1')
    await flushPromises()
    await expect.poll(() => pageLoadingEnd.mock.calls.length).toBeGreaterThan(0)
    vi.clearAllMocks()
    scrollToY(500)

    await router[method]('/fixed-key-scroll-top/2')
    await flushPromises()
    await expect.poll(() => pageLoadingEnd.mock.calls.length).toBeGreaterThan(0)

    await expect.poll(() => window.scrollY).toBe(0)
  })
})

describe('scroll restoration with hash on the same page', () => {
  let wrapper: VueWrapper<unknown>

  beforeAll(async () => {
    wrapper = await mountSuspended(defineComponent({ setup: () => () => h(NuxtPage) }))
  })

  afterAll(() => {
    wrapper.unmount()
  })

  beforeEach(async () => {
    vi.restoreAllMocks()
    await navigateTo('/')
    await flushPromises()
    // leaving a hash scrolls once the page renders
    await sleep(20)
  })

  // the router scrolls to the target like a native link, see its tests for encoded ids and `scroll-margin` (#36460)
  function addTarget (id: string, top: number) {
    const element = document.createElement('h2')
    element.id = id
    // happy-dom does not scroll
    element.scrollIntoView = () => window.scrollTo({ top, behavior: 'instant' })
    document.body.appendChild(element)
    onTestFinished(() => element.remove())
  }

  it('scrolls to the hash target', async () => {
    addTarget('section', 300)

    await navigateTo('/#section')
    await expect.poll(() => window.scrollY).toBe(300)
  })

  it('scrolls to the current hash target again', async () => {
    addTarget('section', 300)
    await navigateTo('/#section')
    await expect.poll(() => window.scrollY).toBe(300)
    scrollToY(0)

    await navigateTo('/#section')
    await expect.poll(() => window.scrollY).toBe(300)
  })

  it('keeps the position when only the query changes', async () => {
    scrollToY(500)

    await navigateTo('/?page=2')
    await flushPromises()
    await sleep(50)

    expect(window.scrollY).toBe(500)
  })

  // https://github.com/nuxt/nuxt/issues/37124
  it('keeps the position when only the query changes with a hash', async () => {
    addTarget('section', 300)
    await navigateTo('/?tab=npm#section')
    await flushPromises()
    await sleep(50)
    scrollToY(500)

    await navigateTo('/?tab=pnpm#section')
    await flushPromises()
    await sleep(50)

    expect(window.scrollY).toBe(500)
  })
})

describe('scroll restoration between pages', () => {
  let wrapper: VueWrapper<unknown>
  const cleanups: Array<() => void> = []
  const pageLoadingEnd = vi.fn()

  beforeAll(async () => {
    cleanups.push(
      addRoute({ path: '/shared-component-1', component: SyncComponent }),
      addRoute({ path: '/shared-component-2', component: SyncComponent }),
      addRoute({
        path: '/nested-scroll/:foo',
        component: NestedPageParent,
        children: [{ path: ':bar', component: SyncComponent }, { path: 'user-:group', component: SyncComponent }],
      }),
      addRoute({
        path: '/scroll-to-top-fn/:id',
        component: SyncComponent,
        meta: { scrollToTop: to => to.query.scrollToTop?.[0] === 'true' },
      }),
      useNuxtApp().hook('page:loading:end', pageLoadingEnd),
    )
    wrapper = await mountSuspended(defineComponent({ setup: () => () => h(NuxtPage) }))
  })

  afterAll(() => {
    wrapper.unmount()
    for (const cleanup of cleanups) {
      cleanup()
    }
  })

  async function navigateFrom (from: string, to: string) {
    await navigateTo(from)
    await flushPromises()
    await expect.poll(() => pageLoadingEnd.mock.calls.length).toBeGreaterThan(0)
    await sleep(50)
    vi.restoreAllMocks()
    vi.clearAllMocks()
    scrollToY(500)

    await navigateTo(to)
    await flushPromises()
    await expect.poll(() => pageLoadingEnd.mock.calls.length).toBeGreaterThan(0)
  }

  // https://github.com/nuxt/nuxt/issues/22402, https://github.com/nuxt/nuxt/issues/20523
  it.each([
    ['between routes sharing a component', '/shared-component-1', '/shared-component-2'],
    ['between sibling nested routes', '/nested-scroll/foo/test', '/nested-scroll/foo/user-test'],
    ['when a `scrollToTop` function allows it', '/scroll-to-top-fn/a', '/scroll-to-top-fn/b?scrollToTop=true'],
  ])('should scroll to top %s', async (_, from, to) => {
    await navigateFrom(from, to)
    await expect.poll(() => window.scrollY).toBe(0)
  })

  it('should not scroll to top when a `scrollToTop` function forbids it', async () => {
    await navigateFrom('/scroll-to-top-fn/a', '/scroll-to-top-fn/b?scrollToTop=false')
    await sleep(50)
    expect(window.scrollY).toBe(500)
  })
})

describe('scroll restoration of a page', () => {
  it('lets a page replace the restore of Nuxt', async () => {
    const restore = vi.fn()
    const cleanups = [
      addRoute({ path: '/custom-scroll', component: defineComponent({ setup () {
        useScrollRestoration({ restore })
        return () => h('div')
      } }) }),
      addRoute({ path: '/default-scroll', component: SyncComponent }),
    ]
    const wrapper = await mountSuspended(defineComponent({ setup: () => () => h(NuxtPage) }))
    onTestFinished(() => {
      wrapper.unmount()
      for (const cleanup of cleanups) { cleanup() }
    })
    await navigateTo('/default-scroll')
    await flushPromises()
    await sleep(20)
    const scrollTo = vi.spyOn(globalThis, 'scrollTo').mockImplementation(() => { })
    scrollTo.mockClear()

    await navigateTo('/custom-scroll')
    await expect.poll(() => restore.mock.calls.length).toBe(1)
    await sleep(20)

    expect(scrollTo).not.toHaveBeenCalled()
  })
})

const sleep = (ms: number) => new Promise(resolve => setTimeout(resolve, ms))

function scrollToY (top: number) {
  window.scrollTo({ top, behavior: 'instant' })
  expect(window.scrollY).toBe(top)
}

const NestedPageParent = defineComponent({
  setup () {
    return () => h('div', [h(NuxtPage)])
  },
})

const SyncComponent = defineComponent({ setup: () => () => h('div') })
const AsyncComponent = defineComponent({
  async setup () {
    await sleep(10)
    return () => h('div')
  },
})
