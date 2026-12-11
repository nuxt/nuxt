/// <reference path="../fixtures/basic/.nuxt/nuxt.d.ts" />

import { afterAll, beforeAll, beforeEach, describe, expect, it, onTestFinished, vi } from 'vitest'

import { mountSuspended } from '@nuxt/test-utils/runtime'
import type { TransitionProps } from 'vue'
import type { VueWrapper } from '@vue/test-utils'
import { flushPromises } from '@vue/test-utils'
import { NuxtLayout, NuxtPage } from '#components'
import layouts from '#build/layouts.mjs'

describe('scrollBehavior of router options with global transition', () => {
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

    router.addRoute({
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
    router.removeRoute('transitions')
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

// https://github.com/nuxt/nuxt/issues/37130
describe('scrollBehavior with a transition that shows both pages at once', () => {
  let wrapper: VueWrapper<unknown>
  let scrollTo: ReturnType<typeof vi.spyOn>
  const cleanups: Array<() => void> = []

  const pageTransitionFinish = vi.fn()
  const pageLoadingEnd = vi.fn()
  const transition = ref<TransitionProps>()

  beforeAll(async () => {
    const router = useRouter()
    cleanups.push(
      router.addRoute({ path: '/overlap/a', component: SyncComponent }),
      router.addRoute({ path: '/overlap/b', component: SyncComponent }),
      router.addRoute({ path: '/overlap/meta-a', component: SyncComponent, meta: { pageTransition: { name: 'fade', duration: 50 } } }),
      router.addRoute({ path: '/overlap/meta-b', component: SyncComponent, meta: { pageTransition: { name: 'fade', duration: 50 } } }),
      useNuxtApp().hook('page:transition:finish', pageTransitionFinish),
      useNuxtApp().hook('page:loading:end', pageLoadingEnd),
    )
    wrapper = await mountSuspended(defineComponent({
      setup: () => () => h(NuxtPage, { transition: transition.value }),
    }), { global: { stubs: { transition: false } } })
  })

  afterAll(() => {
    wrapper.unmount()
    for (const cleanup of cleanups) {
      cleanup()
    }
  })

  // go to `path` and wait for that navigation's own scroll and transition, so their events can't leak into the next one
  async function settleAt (path: string) {
    const router = useRouter()
    if (router.currentRoute.value.fullPath !== path) {
      const scrolledAt: string[] = []
      vi.spyOn(globalThis, 'scrollTo').mockImplementation(() => { scrolledAt.push(router.currentRoute.value.fullPath) })
      await navigateTo(path)
      await flushPromises()
      await expect.poll(() => scrolledAt).toContain(path)
    }
    await expect.poll(() => useNuxtApp()['~transitionPromise']).toBeUndefined()
  }

  async function navigateFrom (from: string, to: string | (() => unknown)) {
    await settleAt(from)
    vi.clearAllMocks()
    scrollTo = vi.spyOn(globalThis, 'scrollTo').mockImplementation(() => { })

    await (typeof to === 'string' ? navigateTo(to) : to())
    await flushPromises()
    await expect.poll(() => pageLoadingEnd.mock.calls.length).toBeGreaterThan(0)
    await expect.poll(() => pageTransitionFinish.mock.calls.length).toBeGreaterThan(0)
    await expect.poll(() => scrollTo.mock.calls.length).toBeGreaterThan(0)
  }

  it.each([
    ['with no mode', { name: 'fade', duration: 50 }],
    ['with `in-out` mode', { name: 'fade', mode: 'in-out', duration: 50 }],
  ] as const)('should scroll to top before the transition ends %s', async (_, props) => {
    transition.value = props
    await navigateFrom('/overlap/a', '/overlap/b')
    expect(scrollTo).toHaveBeenCalledWith({ left: 0, top: 0 })
    expect(scrollTo).toHaveBeenCalledBefore(pageTransitionFinish)
  })

  it('should scroll to top before the transition ends with a `pageTransition` from page meta', async () => {
    transition.value = undefined
    await navigateFrom('/overlap/meta-a', '/overlap/meta-b')
    expect(scrollTo).toHaveBeenCalledWith({ left: 0, top: 0 })
    expect(scrollTo).toHaveBeenCalledBefore(pageTransitionFinish)
  })

  it('should wait for the transition to end with `out-in` mode', async () => {
    transition.value = { name: 'fade', mode: 'out-in', duration: 50 }
    await navigateFrom('/overlap/a', '/overlap/b')
    expect(pageTransitionFinish).toHaveBeenCalledBefore(scrollTo)
  })

  it('should wait for the transition to end when scrolling to a hash', async () => {
    const element = document.createElement('h2')
    element.id = 'section'
    document.body.appendChild(element)
    onTestFinished(() => element.remove())
    transition.value = { name: 'fade', duration: 50 }
    await navigateFrom('/overlap/a', '/overlap/b#section')
    expect(pageTransitionFinish).toHaveBeenCalledBefore(scrollTo)
  })

  it('should wait for the transition to end when restoring a saved position', async () => {
    transition.value = { name: 'fade', duration: 50 }
    await settleAt('/overlap/a')
    await navigateFrom('/overlap/b', () => useRouter().back())
    expect(useRoute().path).toBe('/overlap/a')
    expect(pageTransitionFinish).toHaveBeenCalledBefore(scrollTo)
  })
})

describe('scrollBehavior with cross-layout transitions (#34196)', () => {
  let router: ReturnType<typeof useRouter>
  let nuxtApp: ReturnType<typeof useNuxtApp>

  let wrapper: VueWrapper<unknown>
  let scrollTo: ReturnType<typeof vi.spyOn>
  const cleanups: Array<() => void> = []

  const pageLoadingEnd = vi.fn()
  const layoutAfterLeave = vi.fn()
  const addedLayouts = ['scroll-layout-a', 'scroll-layout-b']

  beforeAll(async () => {
    router = useRouter()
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

    router.addRoute({
      name: 'scroll-layout-a',
      path: '/scroll-layout-a',
      meta: {
        // @ts-expect-error dynamically-added layout
        layout: 'scroll-layout-a',
        layoutTransition,
      },
      component: defineComponent({ setup: () => () => h('div', 'Page A') }),
    })

    router.addRoute({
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
    router.removeRoute('scroll-layout-a')
    router.removeRoute('scroll-layout-b')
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

describe('scrollBehavior with scrollToTop and fixed page key', () => {
  let router: ReturnType<typeof useRouter>
  let nuxtApp: ReturnType<typeof useNuxtApp>

  let wrapper: VueWrapper<unknown>
  let scrollTo: ReturnType<typeof vi.spyOn>
  const cleanups: Array<() => void> = []

  const pageLoadingEnd = vi.fn()

  const FixedKeyPage = defineComponent({ setup: () => () => h('div', 'Fixed key page') })

  beforeAll(async () => {
    router = useRouter()
    nuxtApp = useNuxtApp()

    cleanups.push(router.addRoute({
      name: 'fixed-key-scroll-top',
      path: '/fixed-key-scroll-top/:id',
      meta: { key: 'fixed-key-scroll-top', scrollToTop: true },
      component: FixedKeyPage,
    }))

    cleanups.push(router.addRoute({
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
    vi.clearAllMocks()
    scrollTo = vi.spyOn(globalThis, 'scrollTo').mockImplementation(() => { })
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

    await router[method]('/fixed-key-no-scroll-top/2')
    await flushPromises()
    await expect.poll(() => pageLoadingEnd.mock.calls.length).toBeGreaterThan(0)

    expect(scrollTo).not.toHaveBeenCalled()
  })

  // https://github.com/nuxt/nuxt/issues/31654
  it.each(['push', 'replace'] as const)('should scroll to top on router.%s when page key is unchanged but scrollToTop is true', async (method) => {
    await navigateTo('/fixed-key-scroll-top/1')
    await flushPromises()
    await expect.poll(() => pageLoadingEnd.mock.calls.length).toBeGreaterThan(0)
    vi.clearAllMocks()

    await router[method]('/fixed-key-scroll-top/2')
    await flushPromises()
    await expect.poll(() => pageLoadingEnd.mock.calls.length).toBeGreaterThan(0)

    expect(scrollTo).toHaveBeenCalledWith({ left: 0, top: 0 })
  })
})

describe('scrollBehavior with hash on the same page', () => {
  // https://github.com/nuxt/nuxt/issues/36460
  it.each(['section', '5-tips'])('should respect scroll-margin-top and root scroll-padding-top for the #%s target', async (id) => {
    document.documentElement.style.scrollPaddingTop = '10px'
    const element = document.createElement('h2')
    element.id = id
    element.style.scrollMarginTop = '40px'
    document.body.appendChild(element)
    onTestFinished(() => {
      element.remove()
      document.documentElement.style.scrollPaddingTop = ''
    })

    const router = useRouter()
    // eslint-disable-next-line @typescript-eslint/no-deprecated
    const position = await router.options.scrollBehavior!(router.resolve(`/#${id}`), router.resolve('/'), null)

    expect(position).toMatchObject({ el: `#${id}`, top: 50 })
  })
})

describe('scrollBehavior between pages', () => {
  let wrapper: VueWrapper<unknown>
  let scrollTo: ReturnType<typeof vi.spyOn>
  const cleanups: Array<() => void> = []
  const pageLoadingEnd = vi.fn()

  beforeAll(async () => {
    const router = useRouter()
    cleanups.push(
      router.addRoute({ path: '/shared-component-1', component: SyncComponent }),
      router.addRoute({ path: '/shared-component-2', component: SyncComponent }),
      router.addRoute({
        path: '/nested-scroll/:foo',
        component: NestedPageParent,
        children: [{ path: ':bar', component: SyncComponent }, { path: 'user-:group', component: SyncComponent }],
      }),
      router.addRoute({
        path: '/scroll-to-top-fn/:id',
        component: SyncComponent,
        meta: { scrollToTop: to => to.query.scrollToTop === 'true' },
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
    vi.clearAllMocks()
    scrollTo = vi.spyOn(globalThis, 'scrollTo').mockImplementation(() => { })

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
    await expect.poll(() => scrollTo.mock.calls.length).toBeGreaterThan(0)
    expect(scrollTo).toHaveBeenCalledWith({ left: 0, top: 0 })
  })

  it('should not scroll to top when a `scrollToTop` function forbids it', async () => {
    await navigateFrom('/scroll-to-top-fn/a', '/scroll-to-top-fn/b?scrollToTop=false')
    await sleep(50)
    expect(scrollTo).not.toHaveBeenCalled()
  })
})

const sleep = (ms: number) => new Promise(resolve => setTimeout(resolve, ms))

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
