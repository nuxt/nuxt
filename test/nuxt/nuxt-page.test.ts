/// <reference path="../fixtures/basic/.nuxt/nuxt.d.ts" />

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { flushPromises } from '@vue/test-utils'
import { mountSuspended } from '@nuxt/test-utils/runtime'
import { NuxtLayout, NuxtPage } from '#components'
import { createPageMetaError } from '../../packages/nuxt/src/pages/runtime/page-meta'
import { clearError, useError } from '#app/composables/error'
import { addRoute, removeRoute } from './utils/routes'

describe('NuxtPage with nested routes of different depths (#33766)', () => {
  let nuxtApp: ReturnType<typeof useNuxtApp>
  let resolveA: undefined | (() => void)
  let resolveB: undefined | (() => void)

  const counts = {
    sectionA: { setup: 0, render: 0 },
    nestedA: { setup: 0, render: 0 },
    deepA: { setup: 0, render: 0 },
    sectionB: { setup: 0, render: 0 },
    nestedB: { setup: 0, render: 0 },
  }

  function resetCounts () {
    Object.values(counts).forEach((c) => { c.setup = 0; c.render = 0 })
  }

  beforeEach(() => {
    nuxtApp = useNuxtApp()
    resolveA = undefined
    resolveB = undefined
    resetCounts()

    // Section A: 3 levels deep (/section-a/nested/deep)
    addRoute({
      name: 'section-a',
      path: '/section-a',
      component: defineComponent({
        name: 'section-a',
        setup () {
          counts.sectionA.setup++
          return () => {
            counts.sectionA.render++
            return h('div', { 'data-testid': 'section-a' }, [
              h('span', 'Section A'),
              h(NuxtPage),
            ])
          }
        },
      }),
      children: [
        {
          name: 'section-a-nested',
          path: 'nested',
          component: defineComponent({
            name: 'section-a-nested',
            setup () {
              counts.nestedA.setup++
              return () => {
                counts.nestedA.render++
                return h('div', { 'data-testid': 'nested-a' }, [
                  h('span', 'Nested A'),
                  h(NuxtPage),
                ])
              }
            },
          }),
          children: [
            {
              name: 'section-a-nested-deep',
              path: 'deep',
              component: defineComponent({
                name: 'section-a-nested-deep',
                async setup () {
                  counts.deepA.setup++
                  await new Promise<void>((r) => { resolveA = r })
                  return () => {
                    counts.deepA.render++
                    return h('div', { 'data-testid': 'deep-a' }, 'Deep A Content')
                  }
                },
              }),
            },
          ],
        },
      ],
    })

    // Section B: 2 levels deep (/section-b/nested)
    addRoute({
      name: 'section-b',
      path: '/section-b',
      component: defineComponent({
        name: 'section-b',
        setup () {
          counts.sectionB.setup++
          return () => {
            counts.sectionB.render++
            return h('div', { 'data-testid': 'section-b' }, [
              h('span', 'Section B'),
              h(NuxtPage),
            ])
          }
        },
      }),
      children: [
        {
          name: 'section-b-nested',
          path: 'nested',
          component: defineComponent({
            name: 'section-b-nested',
            async setup () {
              counts.nestedB.setup++
              await new Promise<void>((r) => { resolveB = r })
              return () => {
                counts.nestedB.render++
                return h('div', { 'data-testid': 'nested-b' }, 'Nested B Content')
              }
            },
          }),
        },
      ],
    })
  })

  afterEach(() => {
    removeRoute('section-a')
    removeRoute('section-b')
  })

  it('should have correct setup and render counts when navigating from deeper to shallower route', async () => {
    const el = await mountSuspended({
      setup () {
        return () => h(NuxtLayout, {}, { default: () => h(NuxtPage) })
      },
    })

    // Navigate to deep route (3 levels)
    await navigateTo('/section-a/nested/deep')
    resolveA!()
    await new Promise<void>(resolve => nuxtApp.hooks.hookOnce('page:finish', () => resolve()))
    await flushPromises()

    expect(el.html()).toContain('Section A')
    expect(el.html()).toContain('Nested A')
    expect(el.html()).toContain('Deep A Content')

    expect(counts.sectionA).toEqual({ setup: 1, render: 2 })
    expect(counts.nestedA).toEqual({ setup: 1, render: 1 })
    expect(counts.deepA).toEqual({ setup: 1, render: 1 })

    // Navigate to shallower route (2 levels)
    await navigateTo('/section-b/nested')
    resolveB!()
    await new Promise<void>(resolve => nuxtApp.hooks.hookOnce('page:finish', () => resolve()))
    await flushPromises()

    expect(el.html()).toContain('Section B')
    expect(el.html()).toContain('Nested B Content')
    expect(el.html()).not.toContain('Section A')
    expect(el.html()).not.toContain('Nested A')
    expect(el.html()).not.toContain('Deep A Content')

    expect(counts.sectionA).toEqual({ setup: 1, render: 2 })
    expect(counts.nestedA).toEqual({ setup: 1, render: 1 })
    expect(counts.deepA).toEqual({ setup: 1, render: 1 })
    expect(counts.sectionB).toEqual({ setup: 1, render: 2 })
    expect(counts.nestedB).toEqual({ setup: 1, render: 1 })

    el.unmount()
  })

  it('should have correct setup and render counts when navigating from shallower to deeper route', async () => {
    const el = await mountSuspended({
      setup () {
        return () => h(NuxtLayout, {}, { default: () => h(NuxtPage) })
      },
    })

    // Navigate to shallow route (2 levels)
    await navigateTo('/section-b/nested')
    resolveB!()
    await new Promise<void>(resolve => nuxtApp.hooks.hookOnce('page:finish', () => resolve()))
    await flushPromises()

    expect(el.html()).toContain('Section B')
    expect(el.html()).toContain('Nested B Content')

    expect(counts.sectionB).toEqual({ setup: 1, render: 2 })
    expect(counts.nestedB).toEqual({ setup: 1, render: 1 })

    // Navigate to deeper route (3 levels)
    await navigateTo('/section-a/nested/deep')
    resolveA!()
    await new Promise<void>(resolve => nuxtApp.hooks.hookOnce('page:finish', () => resolve()))
    await flushPromises()

    expect(el.html()).toContain('Section A')
    expect(el.html()).toContain('Nested A')
    expect(el.html()).toContain('Deep A Content')
    expect(el.html()).not.toContain('Section B')
    expect(el.html()).not.toContain('Nested B Content')

    expect(counts.sectionB).toEqual({ setup: 1, render: 2 })
    expect(counts.nestedB).toEqual({ setup: 1, render: 1 })
    expect(counts.sectionA).toEqual({ setup: 1, render: 2 })
    expect(counts.nestedA).toEqual({ setup: 1, render: 1 })
    expect(counts.deepA).toEqual({ setup: 1, render: 1 })

    el.unmount()
  })

  it('should have correct setup and render counts after multiple navigations', async () => {
    const el = await mountSuspended({
      setup () {
        return () => h(NuxtLayout, {}, { default: () => h(NuxtPage) })
      },
    })

    // Nav 1: Deep route (3 levels)
    await navigateTo('/section-a/nested/deep')
    resolveA!()
    await new Promise<void>(resolve => nuxtApp.hooks.hookOnce('page:finish', () => resolve()))
    await flushPromises()
    expect(el.html()).toContain('Deep A Content')

    expect(counts.sectionA).toEqual({ setup: 1, render: 2 })
    expect(counts.nestedA).toEqual({ setup: 1, render: 1 })
    expect(counts.deepA).toEqual({ setup: 1, render: 1 })
    expect(counts.sectionB).toEqual({ setup: 0, render: 0 })
    expect(counts.nestedB).toEqual({ setup: 0, render: 0 })

    // Nav 2: Shallow route (2 levels)
    await navigateTo('/section-b/nested')
    resolveB!()
    await new Promise<void>(resolve => nuxtApp.hooks.hookOnce('page:finish', () => resolve()))
    await flushPromises()
    expect(el.html()).toContain('Nested B Content')
    expect(el.html()).not.toContain('Deep A Content')

    expect(counts.sectionA).toEqual({ setup: 1, render: 2 })
    expect(counts.nestedA).toEqual({ setup: 1, render: 1 })
    expect(counts.deepA).toEqual({ setup: 1, render: 1 })
    expect(counts.sectionB).toEqual({ setup: 1, render: 2 })
    expect(counts.nestedB).toEqual({ setup: 1, render: 1 })

    // Nav 3: Back to deep route (3 levels) - components re-mount
    await navigateTo('/section-a/nested/deep')
    resolveA!()
    await new Promise<void>(resolve => nuxtApp.hooks.hookOnce('page:finish', () => resolve()))
    await flushPromises()
    expect(el.html()).toContain('Deep A Content')
    expect(el.html()).not.toContain('Nested B Content')

    expect(counts.sectionA).toEqual({ setup: 2, render: 4 })
    expect(counts.nestedA).toEqual({ setup: 2, render: 2 })
    expect(counts.deepA).toEqual({ setup: 2, render: 2 })
    expect(counts.sectionB).toEqual({ setup: 1, render: 2 })
    expect(counts.nestedB).toEqual({ setup: 1, render: 1 })

    // Nav 4: Back to shallow route (2 levels) - components re-mount
    await navigateTo('/section-b/nested')
    resolveB!()
    await new Promise<void>(resolve => nuxtApp.hooks.hookOnce('page:finish', () => resolve()))
    await flushPromises()
    expect(el.html()).toContain('Nested B Content')
    expect(el.html()).not.toContain('Deep A Content')

    expect(counts.sectionA).toEqual({ setup: 2, render: 4 })
    expect(counts.nestedA).toEqual({ setup: 2, render: 2 })
    expect(counts.deepA).toEqual({ setup: 2, render: 2 })
    expect(counts.sectionB).toEqual({ setup: 2, render: 4 })
    expect(counts.nestedB).toEqual({ setup: 2, render: 2 })

    el.unmount()
  })
})

describe('NuxtPage should re-render when navigating between deeply nested routes of same depth', () => {
  let nuxtApp: ReturnType<typeof useNuxtApp>
  let resolveX: undefined | (() => void)
  let resolveY: undefined | (() => void)

  const counts = {
    treeX: { setup: 0, render: 0 },
    nestedX: { setup: 0, render: 0 },
    deepX: { setup: 0, render: 0 },
    treeY: { setup: 0, render: 0 },
    nestedY: { setup: 0, render: 0 },
    deepY: { setup: 0, render: 0 },
  }

  function resetCounts () {
    Object.values(counts).forEach((c) => { c.setup = 0; c.render = 0 })
  }

  beforeEach(() => {
    nuxtApp = useNuxtApp()
    resolveX = undefined
    resolveY = undefined
    resetCounts()

    // Tree X: 3 levels deep (/tree-x/nested/deep)
    addRoute({
      name: 'tree-x',
      path: '/tree-x',
      component: defineComponent({
        name: 'tree-x',
        setup () {
          counts.treeX.setup++
          return () => {
            counts.treeX.render++
            return h('div', { 'data-testid': 'tree-x' }, [
              h('span', 'Tree X Root'),
              h(NuxtPage),
            ])
          }
        },
      }),
      children: [
        {
          name: 'tree-x-nested',
          path: 'nested',
          component: defineComponent({
            name: 'tree-x-nested',
            setup () {
              counts.nestedX.setup++
              return () => {
                counts.nestedX.render++
                return h('div', { 'data-testid': 'nested-x' }, [
                  h('span', 'Tree X Nested'),
                  h(NuxtPage),
                ])
              }
            },
          }),
          children: [
            {
              name: 'tree-x-nested-deep',
              path: 'deep',
              component: defineComponent({
                name: 'tree-x-nested-deep',
                async setup () {
                  counts.deepX.setup++
                  await new Promise<void>((r) => { resolveX = r })
                  return () => {
                    counts.deepX.render++
                    return h('div', { 'data-testid': 'deep-x' }, 'Tree X Deep Content')
                  }
                },
              }),
            },
          ],
        },
      ],
    })

    // Tree Y: 3 levels deep (/tree-y/nested/deep) - same depth as Tree X
    addRoute({
      name: 'tree-y',
      path: '/tree-y',
      component: defineComponent({
        name: 'tree-y',
        setup () {
          counts.treeY.setup++
          return () => {
            counts.treeY.render++
            return h('div', { 'data-testid': 'tree-y' }, [
              h('span', 'Tree Y Root'),
              h(NuxtPage),
            ])
          }
        },
      }),
      children: [
        {
          name: 'tree-y-nested',
          path: 'nested',
          component: defineComponent({
            name: 'tree-y-nested',
            setup () {
              counts.nestedY.setup++
              return () => {
                counts.nestedY.render++
                return h('div', { 'data-testid': 'nested-y' }, [
                  h('span', 'Tree Y Nested'),
                  h(NuxtPage),
                ])
              }
            },
          }),
          children: [
            {
              name: 'tree-y-nested-deep',
              path: 'deep',
              component: defineComponent({
                name: 'tree-y-nested-deep',
                async setup () {
                  counts.deepY.setup++
                  await new Promise<void>((r) => { resolveY = r })
                  return () => {
                    counts.deepY.render++
                    return h('div', { 'data-testid': 'deep-y' }, 'Tree Y Deep Content')
                  }
                },
              }),
            },
          ],
        },
      ],
    })
  })

  afterEach(() => {
    removeRoute('tree-x')
    removeRoute('tree-y')
  })

  it('should correctly re-render all components when navigating between two 3-level deep routes', async () => {
    const el = await mountSuspended({
      setup () {
        return () => h(NuxtLayout, {}, { default: () => h(NuxtPage) })
      },
    })

    // Navigate to first deep route (tree-x, 3 levels)
    await navigateTo('/tree-x/nested/deep')
    resolveX!()
    await new Promise<void>(resolve => nuxtApp.hooks.hookOnce('page:finish', () => resolve()))
    await flushPromises()

    expect(el.html()).toContain('Tree X Root')
    expect(el.html()).toContain('Tree X Nested')
    expect(el.html()).toContain('Tree X Deep Content')
    expect(el.html()).not.toContain('Tree Y')

    expect(counts.treeX).toEqual({ setup: 1, render: 2 })
    expect(counts.nestedX).toEqual({ setup: 1, render: 1 })
    expect(counts.deepX).toEqual({ setup: 1, render: 1 })
    expect(counts.treeY).toEqual({ setup: 0, render: 0 })
    expect(counts.nestedY).toEqual({ setup: 0, render: 0 })
    expect(counts.deepY).toEqual({ setup: 0, render: 0 })

    // Navigate to second deep route (tree-y, also 3 levels) - SAME DEPTH
    await navigateTo('/tree-y/nested/deep')
    resolveY!()
    await new Promise<void>(resolve => nuxtApp.hooks.hookOnce('page:finish', () => resolve()))
    await flushPromises()

    // Verify Tree Y content is now rendered (NOT stale Tree X content)
    expect(el.html()).toContain('Tree Y Root')
    expect(el.html()).toContain('Tree Y Nested')
    expect(el.html()).toContain('Tree Y Deep Content')
    expect(el.html()).not.toContain('Tree X Root')
    expect(el.html()).not.toContain('Tree X Nested')
    expect(el.html()).not.toContain('Tree X Deep Content')

    expect(counts.treeX).toEqual({ setup: 1, render: 2 })
    expect(counts.nestedX).toEqual({ setup: 1, render: 1 })
    expect(counts.deepX).toEqual({ setup: 1, render: 1 })
    expect(counts.treeY).toEqual({ setup: 1, render: 2 })
    expect(counts.nestedY).toEqual({ setup: 1, render: 1 })
    expect(counts.deepY).toEqual({ setup: 1, render: 1 })

    el.unmount()
  })

  it('should correctly re-render when navigating back and forth between same-depth routes', async () => {
    const el = await mountSuspended({
      setup () {
        return () => h(NuxtLayout, {}, { default: () => h(NuxtPage) })
      },
    })

    // Nav 1: Tree X
    await navigateTo('/tree-x/nested/deep')
    resolveX!()
    await new Promise<void>(resolve => nuxtApp.hooks.hookOnce('page:finish', () => resolve()))
    await flushPromises()
    expect(el.html()).toContain('Tree X Deep Content')
    expect(el.html()).not.toContain('Tree Y')

    // Nav 2: Tree Y (same depth)
    await navigateTo('/tree-y/nested/deep')
    resolveY!()
    await new Promise<void>(resolve => nuxtApp.hooks.hookOnce('page:finish', () => resolve()))
    await flushPromises()
    expect(el.html()).toContain('Tree Y Deep Content')
    expect(el.html()).not.toContain('Tree X')

    // Nav 3: Back to Tree X
    await navigateTo('/tree-x/nested/deep')
    resolveX!()
    await new Promise<void>(resolve => nuxtApp.hooks.hookOnce('page:finish', () => resolve()))
    await flushPromises()
    expect(el.html()).toContain('Tree X Deep Content')
    expect(el.html()).not.toContain('Tree Y')

    // Nav 4: Back to Tree Y
    await navigateTo('/tree-y/nested/deep')
    resolveY!()
    await new Promise<void>(resolve => nuxtApp.hooks.hookOnce('page:finish', () => resolve()))
    await flushPromises()
    expect(el.html()).toContain('Tree Y Deep Content')
    expect(el.html()).not.toContain('Tree X')

    expect(counts.treeX).toEqual({ setup: 2, render: 4 })
    expect(counts.nestedX).toEqual({ setup: 2, render: 2 })
    expect(counts.deepX).toEqual({ setup: 2, render: 2 })
    expect(counts.treeY).toEqual({ setup: 2, render: 4 })
    expect(counts.nestedY).toEqual({ setup: 2, render: 2 })
    expect(counts.deepY).toEqual({ setup: 2, render: 2 })

    el.unmount()
  })
})

describe('NuxtPage render counts with synchronous components', () => {
  const counts = {
    parent: { setup: 0, render: 0 },
    child: { setup: 0, render: 0 },
    grandchild: { setup: 0, render: 0 },
  }

  function resetCounts () {
    Object.values(counts).forEach((c) => { c.setup = 0; c.render = 0 })
  }

  beforeEach(() => {
    resetCounts()

    addRoute({
      name: 'sync-parent',
      path: '/sync-parent',
      component: defineComponent({
        name: 'sync-parent',
        setup () {
          counts.parent.setup++
          return () => {
            counts.parent.render++
            return h('div', { id: 'sync-parent' }, [
              h('span', 'Sync Parent'),
              h(NuxtPage),
            ])
          }
        },
      }),
      children: [
        {
          name: 'sync-child',
          path: 'child',
          component: defineComponent({
            name: 'sync-child',
            setup () {
              counts.child.setup++
              return () => {
                counts.child.render++
                return h('div', { id: 'sync-child' }, [
                  h('span', 'Sync Child'),
                  h(NuxtPage),
                ])
              }
            },
          }),
          children: [
            {
              name: 'sync-grandchild',
              path: 'grandchild',
              component: defineComponent({
                name: 'sync-grandchild',
                setup () {
                  counts.grandchild.setup++
                  return () => {
                    counts.grandchild.render++
                    return h('div', { id: 'sync-grandchild' }, 'Sync Grandchild Content')
                  }
                },
              }),
            },
          ],
        },
      ],
    })
  })

  afterEach(() => {
    removeRoute('sync-parent')
  })

  it('should have expected render counts for synchronous nested components', async () => {
    const el = await mountSuspended({
      setup () {
        return () => h(NuxtLayout, {}, { default: () => h(NuxtPage) })
      },
    })

    await navigateTo('/sync-parent/child/grandchild')
    await flushPromises()

    expect(el.html()).toContain('Sync Parent')
    expect(el.html()).toContain('Sync Child')
    expect(el.html()).toContain('Sync Grandchild Content')

    // Parent renders twice, child and grandchild render once
    expect(counts.parent).toEqual({ setup: 1, render: 2 })
    expect(counts.child).toEqual({ setup: 1, render: 1 })
    expect(counts.grandchild).toEqual({ setup: 1, render: 1 })

    el.unmount()
  })

  it('should have expected render counts when navigating deeper within same route tree', async () => {
    const el = await mountSuspended({
      setup () {
        return () => h(NuxtLayout, {}, { default: () => h(NuxtPage) })
      },
    })

    // Navigate to parent level
    resetCounts()
    await navigateTo('/sync-parent')
    await flushPromises()

    expect(counts.parent).toEqual({ setup: 1, render: 2 })
    expect(counts.child).toEqual({ setup: 0, render: 0 })

    // Navigate deeper to child level - parent stays mounted
    resetCounts()
    await navigateTo('/sync-parent/child')
    await flushPromises()

    expect(counts.parent).toEqual({ setup: 0, render: 2 })
    expect(counts.child).toEqual({ setup: 1, render: 1 })

    // Navigate deeper to grandchild level - parent and child stay mounted
    resetCounts()
    await navigateTo('/sync-parent/child/grandchild')
    await flushPromises()

    expect(counts.parent).toEqual({ setup: 0, render: 2 })
    expect(counts.child).toEqual({ setup: 0, render: 1 })
    expect(counts.grandchild).toEqual({ setup: 1, render: 1 })

    el.unmount()
  })
})

// Navigating up the tree (e.g. /a/b/c -> /a/b) doesn't remount any Suspense, so `_route`
// has to be synced from `router.afterEach` rather than `<NuxtPage>`'s `Suspense.onResolve`.
describe('nuxtApp._route should follow the router on tree-narrowing navigations', () => {
  let nuxtApp: ReturnType<typeof useNuxtApp>

  beforeEach(() => {
    nuxtApp = useNuxtApp()

    addRoute({
      name: 'narrowing-parent',
      path: '/narrowing-parent',
      component: defineComponent({
        name: 'narrowing-parent',
        setup: () => () => h('div', [h('span', 'Parent'), h(NuxtPage)]),
      }),
      children: [
        {
          name: 'narrowing-child',
          path: 'child',
          component: defineComponent({
            name: 'narrowing-child',
            setup: () => () => h('div', [h('span', 'Child'), h(NuxtPage)]),
          }),
          children: [
            {
              name: 'narrowing-grandchild',
              path: 'grandchild',
              component: defineComponent({
                name: 'narrowing-grandchild',
                setup: () => () => h('div', 'Grandchild'),
              }),
            },
          ],
        },
      ],
    })
  })

  afterEach(() => {
    removeRoute('narrowing-parent')
  })

  it('should sync _route when navigating from a leaf back to its parent', async () => {
    const el = await mountSuspended({
      setup () {
        return () => h(NuxtLayout, {}, { default: () => h(NuxtPage) })
      },
    })

    await navigateTo('/narrowing-parent/child/grandchild')
    await flushPromises()
    expect(nuxtApp._route.path).toBe('/narrowing-parent/child/grandchild')

    await navigateTo('/narrowing-parent/child')
    await flushPromises()
    expect(nuxtApp._route.path).toBe('/narrowing-parent/child')

    await navigateTo('/narrowing-parent')
    await flushPromises()
    expect(nuxtApp._route.path).toBe('/narrowing-parent')

    el.unmount()
  })
})

// https://github.com/nuxt/nuxt/issues/34967
describe('NuxtPage should render child routes when the parent route omits its component', () => {
  let nuxtApp: ReturnType<typeof useNuxtApp>

  beforeEach(() => {
    nuxtApp = useNuxtApp()

    addRoute({
      name: 'index-34967',
      path: '/index-34967',
      component: defineComponent({
        name: 'index-34967',
        render: () => h('div', { 'data-testid': 'index-34967' }, 'Index'),
      }),
    })

    addRoute({
      // parent route deliberately has no component (added via `pages:extend` without `file`)
      name: 'parent-34967',
      path: '/parent-34967',
      children: [
        {
          name: 'child-34967',
          path: 'child',
          component: defineComponent({
            name: 'child-34967',
            render: () => h('div', { 'data-testid': 'child-34967' }, 'Child'),
          }),
        },
      ],
    })
  })

  afterEach(() => {
    removeRoute('index-34967')
    removeRoute('parent-34967')
  })

  it('renders the child after client-side navigation into a parent without a component', async () => {
    const el = await mountSuspended({
      setup: () => () => h(NuxtLayout, {}, { default: () => h(NuxtPage) }),
    })

    await navigateTo('/index-34967')
    await flushPromises()
    expect(el.html()).toContain('Index')
    expect(nuxtApp._route.path).toBe('/index-34967')

    await navigateTo('/parent-34967/child')
    await flushPromises()
    expect(nuxtApp._route.path).toBe('/parent-34967/child')
    expect(el.html()).toContain('Child')
    expect(el.html()).not.toContain('Index')

    el.unmount()
  })
})

describe('NuxtPage should work with keepalive options', () => {
  let visits = 0
  let router: ReturnType<typeof useRouter>
  beforeEach(() => {
    router = useRouter()
    visits = 0
    addRoute({
      name: 'home',
      path: '/home',
      component: defineComponent({
        name: 'home',
        setup () {
          visits++
          return () => h('div', 'home')
        },
      }),
    })
  })
  afterEach(() => {
    removeRoute('home')
  })

  it('should reload setup every time a page is visited, without keepalive', async () => {
    const el = await mountSuspended({
      setup () {
        return () => h(NuxtLayout, {}, { default: () => h(NuxtPage) })
      },
    })
    await navigateTo('/home')
    await navigateTo('/')
    await navigateTo('/home')
    expect(visits).toBe(2)
    el.unmount()
  })

  it('should not remount a page when keepalive is enabled', async () => {
    const el = await mountSuspended({
      setup () {
        return () => h(NuxtLayout, {}, { default: () => h(NuxtPage, { keepalive: true }) })
      },
    })
    await navigateTo('/home')
    await navigateTo('/')
    await navigateTo('/home')
    expect(visits).toBe(1)
    el.unmount()
  })

  it('should not remount a page when keepalive is granularly enabled (with include)', async () => {
    const el = await mountSuspended({
      setup () {
        return () => h(NuxtLayout, {}, { default: () => h(NuxtPage, { keepalive: { include: ['home'] } }) })
      },
    })
    await navigateTo('/home')
    await navigateTo('/')
    await navigateTo('/home')
    expect(visits).toBe(1)
    el.unmount()
  })

  it('should not remount a page when keepalive is granularly enabled (with exclude)', async () => {
    const el = await mountSuspended({
      setup () {
        return () => h(NuxtLayout, {}, { default: () => h(NuxtPage, { keepalive: { exclude: ['catchall'] } }) })
      },
    })
    await navigateTo('/home')
    await navigateTo('/')
    await navigateTo('/home')
    expect(visits).toBe(1)
    el.unmount()
  })

  it('should not remount a page when keepalive options are modified', async () => {
    const pages = ref('home')
    const el = await mountSuspended({
      setup () {
        return () => h(NuxtLayout, {}, { default: () => h(NuxtPage, { keepalive: { include: pages.value } }) })
      },
    })
    await navigateTo('/home')
    await navigateTo('/')
    await navigateTo('/home')
    pages.value = 'home,catchall'
    await navigateTo('/')
    await navigateTo('/home')
    expect(visits).toBe(1)
    el.unmount()
  })

  // https://github.com/nuxt/nuxt/issues/33610
  it('should keep a page alive when only that page sets keepalive in its route meta', async () => {
    let otherVisits = 0
    addRoute({
      name: 'other',
      path: '/other',
      component: defineComponent({
        name: 'other',
        setup () {
          otherVisits++
          return () => h('div', 'other')
        },
      }),
    })
    const homeRoute = router.getRoutes().find(r => r.name === 'home')!
    homeRoute.meta.keepalive = true

    const el = await mountSuspended({
      setup () {
        return () => h(NuxtLayout, {}, { default: () => h(NuxtPage) })
      },
    })
    await navigateTo('/home')
    await navigateTo('/other')
    await navigateTo('/home')
    expect(visits).toBe(1)
    expect(otherVisits).toBe(1)

    delete homeRoute.meta.keepalive
    removeRoute('other')
    el.unmount()
  })
})

// https://github.com/nuxt/nuxt/issues/35348
describe('NuxtPage should not emit page:finish before the page:start hook chain settles', () => {
  let nuxtApp: ReturnType<typeof useNuxtApp>

  beforeEach(() => {
    nuxtApp = useNuxtApp()

    addRoute({
      name: 'race-35348',
      path: '/race-35348',
      component: defineComponent({
        name: 'race-35348',
        async setup () {
          await Promise.resolve()
          return () => h('div', { 'data-testid': 'race-35348' }, 'Race')
        },
      }),
    })
  })

  afterEach(() => {
    removeRoute('race-35348')
  })

  it('awaits a slow async page:start callback before firing page:finish', async () => {
    const el = await mountSuspended({
      setup: () => () => h(NuxtLayout, {}, { default: () => h(NuxtPage) }),
    })

    const order: string[] = []
    const removeStart = nuxtApp.hooks.hook('page:start', async () => {
      order.push('start:enter')
      await new Promise<void>(resolve => setTimeout(resolve, 50))
      order.push('start:exit')
    })
    const removeFinish = nuxtApp.hooks.hook('page:finish', () => {
      order.push('finish')
    })

    await navigateTo('/race-35348')
    await new Promise<void>(resolve => nuxtApp.hooks.hookOnce('page:finish', () => resolve()))
    await flushPromises()

    expect(order).toEqual(['start:enter', 'start:exit', 'finish'])

    removeStart()
    removeFinish()
    el.unmount()
  })
})

describe('NuxtPage route sync when leaf component is reused (#33107)', () => {
  let nuxtApp: ReturnType<typeof useNuxtApp>
  let resolvers: Array<() => void>

  beforeEach(() => {
    nuxtApp = useNuxtApp()
    resolvers = []

    // A single component matched by two different paths (like a catch-all or `[id]` page)
    addRoute({
      name: 'items',
      path: '/items/:id',
      component: defineComponent({
        name: 'items',
        async setup () {
          const route = useRoute()
          await new Promise<void>((resolve) => { resolvers.push(resolve) })
          return () => h('div', { 'data-testid': 'item-page' }, `item:${route.params.id}`)
        },
      }),
    })
  })

  afterEach(() => {
    removeRoute('items')
  })

  it('does not update the route read outside <NuxtPage> before a param navigation to the same component resolves', async () => {
    const el = await mountSuspended({
      setup () {
        // read outside the page's `<RouteProvider>`, so this resolves to the deferred `nuxtApp._route`
        const route = useRoute()
        return () => h('div', [
          h('span', { 'data-testid': 'outer-path' }, route.path),
          h(NuxtPage),
        ])
      },
    })

    await navigateTo('/items/a')
    resolvers.at(-1)!()
    await new Promise<void>(resolve => nuxtApp.hooks.hookOnce('page:finish', () => resolve()))
    await flushPromises()

    expect(el.get('[data-testid="outer-path"]').text()).toBe('/items/a')
    expect(el.get('[data-testid="item-page"]').text()).toBe('item:a')

    await navigateTo('/items/b')
    await flushPromises()

    expect(el.get('[data-testid="outer-path"]').text()).toBe('/items/a')
    expect(el.get('[data-testid="item-page"]').text()).toBe('item:a')

    resolvers.at(-1)!()
    await new Promise<void>(resolve => nuxtApp.hooks.hookOnce('page:finish', () => resolve()))
    await flushPromises()

    expect(el.get('[data-testid="outer-path"]').text()).toBe('/items/b')
    expect(el.get('[data-testid="item-page"]').text()).toBe('item:b')

    el.unmount()
  })

  it('still syncs the route immediately on a query-only navigation that does not remount the page (#34918)', async () => {
    const el = await mountSuspended({
      setup () {
        const route = useRoute()
        return () => h('div', [
          h('span', { 'data-testid': 'outer-full-path' }, route.fullPath),
          h(NuxtPage),
        ])
      },
    })

    await navigateTo('/items/a')
    resolvers.at(-1)!()
    await new Promise<void>(resolve => nuxtApp.hooks.hookOnce('page:finish', () => resolve()))
    await flushPromises()

    expect(el.get('[data-testid="outer-full-path"]').text()).toBe('/items/a')

    await navigateTo('/items/a?page=2')
    await flushPromises()

    expect(el.get('[data-testid="outer-full-path"]').text()).toBe('/items/a?page=2')

    el.unmount()
  })
})

describe('NuxtPage route sync with nested pages', () => {
  let nuxtApp: ReturnType<typeof useNuxtApp>
  let resolvers: Array<() => void>

  beforeEach(() => {
    nuxtApp = useNuxtApp()
    resolvers = []

    addRoute({
      name: 'nest',
      path: '/nest',
      component: defineComponent({
        name: 'nest',
        setup: () => () => h('div', [h('span', 'nest'), h(NuxtPage)]),
      }),
      children: [
        {
          name: 'nest-a',
          path: 'a',
          component: defineComponent({
            name: 'nest-a',
            setup: () => () => h('div', { 'data-testid': 'child' }, 'child:a'),
          }),
        },
        {
          name: 'nest-b',
          path: 'b',
          component: defineComponent({
            name: 'nest-b',
            async setup () {
              await new Promise<void>((resolve) => { resolvers.push(resolve) })
              return () => h('div', { 'data-testid': 'child' }, 'child:b')
            },
          }),
        },
      ],
    })
    addRoute({
      name: 'no-child-view',
      path: '/no-child-view',
      component: defineComponent({
        name: 'no-child-view',
        setup: () => () => h('div', { 'data-testid': 'no-child-view' }, 'no child view'),
      }),
      children: [
        {
          name: 'no-child-view-x',
          path: 'x',
          component: defineComponent({
            name: 'no-child-view-x',
            setup: () => () => h('div', 'x'),
          }),
        },
      ],
    })
  })

  afterEach(async () => {
    await navigateTo('/')
    await flushPromises()
    removeRoute('nest')
    removeRoute('no-child-view')
  })

  function mountWithOuterRoute () {
    return mountSuspended({
      setup () {
        const route = useRoute()
        return () => h('div', [
          h('span', { 'data-testid': 'outer-path' }, route.path),
          h(NuxtPage),
        ])
      },
    })
  }

  it('does not update the route read outside <NuxtPage> before an async nested child resolves', async () => {
    const el = await mountWithOuterRoute()

    await navigateTo('/nest/a')
    await flushPromises()
    expect(el.get('[data-testid="outer-path"]').text()).toBe('/nest/a')

    await navigateTo('/nest/b')
    await flushPromises()
    expect(el.get('[data-testid="child"]').text()).toBe('child:a')
    expect(el.get('[data-testid="outer-path"]').text()).toBe('/nest/a')

    resolvers.at(-1)!()
    await new Promise<void>(resolve => nuxtApp.hooks.hookOnce('page:finish', () => resolve()))
    await flushPromises()
    expect(el.get('[data-testid="child"]').text()).toBe('child:b')
    expect(el.get('[data-testid="outer-path"]').text()).toBe('/nest/b')

    el.unmount()
  })

  it('updates the route read outside <NuxtPage> when navigating up the tree', async () => {
    const el = await mountWithOuterRoute()

    await navigateTo('/nest/a')
    await flushPromises()
    expect(el.get('[data-testid="outer-path"]').text()).toBe('/nest/a')

    await navigateTo('/nest')
    await flushPromises()
    expect(el.find('[data-testid="child"]').exists()).toBe(false)
    expect(el.get('[data-testid="outer-path"]').text()).toBe('/nest')

    el.unmount()
  })

  it('updates the route read outside <NuxtPage> when the parent page does not render its child', async () => {
    const el = await mountWithOuterRoute()

    await navigateTo('/nest/a')
    await flushPromises()
    expect(el.get('[data-testid="outer-path"]').text()).toBe('/nest/a')

    await navigateTo('/no-child-view/x')
    await flushPromises()
    expect(el.find('[data-testid="no-child-view"]').exists()).toBe(true)
    expect(el.get('[data-testid="outer-path"]').text()).toBe('/no-child-view/x')

    el.unmount()
  })

  it('has the new route in page:finish', async () => {
    const el = await mountWithOuterRoute()

    await navigateTo('/nest/a')
    await flushPromises()

    const paths: string[] = []
    const remove = nuxtApp.hooks.hook('page:finish', () => {
      paths.push(nuxtApp._route.path)
    })

    await navigateTo('/nest/b')
    await flushPromises()
    resolvers.at(-1)!()
    await flushPromises()
    await new Promise(resolve => setTimeout(resolve, 10))

    expect(paths.length).toBeGreaterThan(0)
    expect(paths.every(path => path === '/nest/b')).toBe(true)

    remove()
    el.unmount()
  })
})

// Bug #6592
describe('NuxtPage with page keys', () => {
  let setupRuns = 0

  function addChildParentRoute (name: string, key: string | ((route: ReturnType<typeof useRoute>) => string)) {
    addRoute({
      name,
      path: `/${name}`,
      component: defineComponent({
        name,
        setup: () => () => h('div', [`${name}`, h(NuxtPage)]),
      }),
      children: [
        {
          name: `${name}-foo`,
          path: ':foo',
          meta: { key },
          component: defineComponent({
            name: `${name}-foo`,
            setup () {
              setupRuns++
              const route = useRoute()
              return () => h('div', { id: `page-${route.params.foo}` }, `[${name}/${route.params.foo}]`)
            },
          }),
        },
      ],
    })
  }

  beforeEach(() => {
    setupRuns = 0
    addChildParentRoute('fixed-keyed-child-parent', 'keyed')
    addChildParentRoute('keyed-child-parent', route => 'keyed-' + route.params.foo)
  })

  afterEach(async () => {
    await navigateTo('/')
    await flushPromises()
    removeRoute('fixed-keyed-child-parent')
    removeRoute('keyed-child-parent')
  })

  it('should not cause run of setup if navigation not change page key and layout', async () => {
    const el = await mountSuspended({
      setup: () => () => h(NuxtLayout, {}, { default: () => h(NuxtPage) }),
    })

    await navigateTo('/fixed-keyed-child-parent/0')
    await flushPromises()
    expect(setupRuns).toBe(1)

    await navigateTo('/fixed-keyed-child-parent/1')
    await flushPromises()
    expect(el.html()).toContain('id="page-1"')
    expect(setupRuns).toBe(1)

    el.unmount()
  })

  it('will cause run of setup if navigation changed page key', async () => {
    const el = await mountSuspended({
      setup: () => () => h(NuxtLayout, {}, { default: () => h(NuxtPage) }),
    })

    await navigateTo('/keyed-child-parent/0')
    await flushPromises()
    expect(setupRuns).toBe(1)

    await navigateTo('/keyed-child-parent/1')
    await flushPromises()
    expect(el.html()).toContain('id="page-1"')
    expect(setupRuns).toBe(2)

    el.unmount()
  })
})

describe('NuxtPage transitions on nested child routes (#12361)', () => {
  const hooks: string[] = []

  beforeEach(() => {
    hooks.length = 0

    addRoute({
      name: 'parent-12361',
      path: '/parent-12361',
      component: defineComponent({
        name: 'parent-12361',
        render: () => h('div', { 'data-testid': 'parent-12361' }, [
          h('span', 'Parent'),
          h(NuxtPage, {
            transition: {
              css: false,
              onEnter: (_el: Element, done: () => void) => { hooks.push('enter'); done() },
              onLeave: (_el: Element, done: () => void) => { hooks.push('leave'); done() },
            },
          }),
        ]),
      }),
      children: [
        {
          name: 'child-12361',
          path: 'child',
          component: defineComponent({
            name: 'child-12361',
            render: () => h('div', { 'data-testid': 'child-12361' }, 'Child'),
          }),
        },
      ],
    })
  })

  afterEach(async () => {
    await navigateTo('/')
    await flushPromises()
    removeRoute('parent-12361')
  })

  it('runs enter and leave transitions when a child route is added or removed', async () => {
    const el = await mountSuspended({
      setup: () => () => h(NuxtLayout, {}, { default: () => h(NuxtPage) }),
    }, { global: { stubs: { transition: false } } })

    await navigateTo('/parent-12361')
    await flushPromises()
    expect(el.html()).toContain('Parent')
    expect(el.html()).not.toContain('Child')

    await navigateTo('/parent-12361/child')
    await flushPromises()
    expect(el.html()).toContain('Child')
    expect(hooks).toEqual(['enter'])

    await navigateTo('/parent-12361')
    await flushPromises()
    expect(el.html()).not.toContain('Child')
    expect(hooks).toEqual(['enter', 'leave'])

    el.unmount()
  })
})

describe('NuxtPage loading hooks', () => {
  let router: ReturnType<typeof useRouter>
  let nuxtApp: ReturnType<typeof useNuxtApp>
  let resolvePage: undefined | (() => void)
  let el: Awaited<ReturnType<typeof mountSuspended>>
  let unhooks: Array<() => void>
  let events: string[]
  const pending = ref(false)

  beforeEach(async () => {
    router = useRouter()
    nuxtApp = useNuxtApp()
    resolvePage = undefined
    events = []
    pending.value = false

    const SlowPage = defineComponent({
      async setup () {
        await new Promise<void>((resolve) => { resolvePage = resolve })
        return () => h('div', 'slow')
      },
    })
    addRoute({ name: 'slow-loading', path: '/slow-loading', component: SlowPage })
    addRoute({
      name: 'loading-parent',
      path: '/loading-parent',
      component: defineComponent({ setup: () => () => h('div', [h(NuxtPage)]) }),
      children: [{ name: 'loading-child', path: 'child', component: SlowPage }],
    })

    el = await mountSuspended({ setup: () => () => h(NuxtPage, { 'data-pending': pending.value }) })
    unhooks = [
      nuxtApp.hook('page:finish', () => { events.push('page:finish') }),
      nuxtApp.hook('page:loading:end', () => { events.push('page:loading:end') }),
    ]
  })

  afterEach(async () => {
    for (const unhook of unhooks) { unhook() }
    el.unmount()
    await navigateTo('/')
    removeRoute('slow-loading')
    removeRoute('loading-parent')
  })

  it('does not call `page:loading:end` early when NuxtPage re-renders during navigation', async () => {
    unhooks.push(nuxtApp.hook('page:start', () => { pending.value = true }))

    await navigateTo('/slow-loading')
    await flushPromises()
    expect(events).toEqual([])

    resolvePage!()
    await flushPromises()
    expect(events).toEqual(['page:finish', 'page:loading:end'])
  })

  it('does not call `page:loading:end` early when NuxtPage re-renders before the route changes', async () => {
    unhooks.push(router.beforeResolve(async () => {
      pending.value = true
      await nextTick()
      await nextTick()
    }))

    await navigateTo('/slow-loading')
    await flushPromises()
    expect(events).toEqual([])

    resolvePage!()
    await flushPromises()
    expect(events).toEqual(['page:finish', 'page:loading:end'])
  })

  it('does not call `page:loading:end` early on a same-key navigation while the page is pending', async () => {
    await navigateTo('/slow-loading')
    await flushPromises()
    await navigateTo('/slow-loading?foo=bar')
    await flushPromises()
    expect(events).toEqual([])

    resolvePage!()
    await flushPromises()
    expect(events).toEqual(['page:finish', 'page:loading:end'])
  })

  it('does not call `page:loading:end` early when returning to a child route', async () => {
    await navigateTo('/loading-parent/child')
    await flushPromises()
    resolvePage!()
    await flushPromises()
    await navigateTo('/loading-parent')
    await flushPromises()
    events = []

    await navigateTo('/loading-parent/child')
    await flushPromises()
    expect(events).toEqual([])

    resolvePage!()
    await flushPromises()
    expect(events).toEqual(['page:finish', 'page:loading:end'])
  })
})

describe('createPageMetaError', () => {
  afterEach(async () => {
    vi.restoreAllMocks()
    await clearError()
    await navigateTo('/')
  })

  it('should fail navigation to the page with a fatal error', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {})
    addRoute({
      name: 'page-meta-error',
      path: '/page-meta-error',
      component: defineComponent({ template: '<div />' }),
      meta: createPageMetaError(new Error('setup value')),
    })

    await expect(navigateTo('/page-meta-error')).rejects.toMatchObject({ status: 500, fatal: true })

    expect(useRoute().path).not.toBe('/page-meta-error')
    expect(useError().value).toMatchObject({ status: 500, statusText: 'NUXT_E2013', fatal: true })
    removeRoute('page-meta-error')
  })
})
