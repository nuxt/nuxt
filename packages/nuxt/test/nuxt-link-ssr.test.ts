import { describe, expect, it, vi } from 'vitest'
import * as vue from 'vue'
import { createApp, defineComponent, h, withCtx } from 'vue'
import type { ComponentInternalInstance, VNode } from 'vue'
import { renderToString, ssrRenderComponent, ssrRenderSlot } from 'vue/server-renderer'
import { createMemoryHistory, createRouter } from 'vue-router'
import type { Router } from 'vue-router'

const nuxtApp = {
  hooks: { callHook: () => Promise.resolve() },
  ssrContext: {} as { islandContext?: object },
  $config: { app: { baseURL: '/' }, public: {} },
  $router: undefined as Router | undefined,
}

vi.mock('#internal/nuxt/paths', () => ({
  baseURL: () => nuxtApp.$config.app.baseURL,
}))

vi.mock('#app/nuxt', async () => {
  const { getCurrentInstance } = await import('vue')
  return {
    useRuntimeConfig: () => nuxtApp.$config,
    // the app cannot be resolved during rendering
    useNuxtApp: () => {
      const instance = getCurrentInstance() as (ComponentInternalInstance & { render?: unknown }) | null
      if (!instance || instance.render) { throw new Error('The Nuxt instance is not available') }
      return nuxtApp
    },
    tryUseNuxtApp: () => nuxtApp,
  }
})

const { defineNuxtLink } = await import('#app/components/nuxt-link')
const { ssrRenderNuxtLink } = await import('#app/components/nuxt-link-ssr-render')

const Stub = defineComponent({ setup: () => () => h('div') })
const routes = [
  { path: '/', component: Stub },
  {
    path: '/parent',
    component: Stub,
    children: [
      { path: '', component: Stub },
      { path: 'child/:id?', component: Stub },
    ],
  },
  { path: '/named/:id', name: 'named', component: Stub, alias: '/aliased/:id' },
  { path: '/query', component: Stub },
]

interface Case {
  name: string
  options?: Record<string, unknown>
  props?: Record<string, unknown>
  attrs?: Record<string, unknown>
  at?: string
  slot?: (props: any) => VNode | VNode[] | string
  routerOptions?: Record<string, unknown>
}

async function renderLink (testCase: Case, server: boolean, buffer = false) {
  vi.stubGlobal('__TEST_SERVER__', server)

  const router = createRouter({ history: createMemoryHistory(), routes, ...testCase.routerOptions })
  nuxtApp.$router = router
  await router.push(testCase.at ?? '/')
  await router.isReady()

  const Link = defineNuxtLink({ componentName: 'NuxtLink', ...testCase.options })
  const props = { ...testCase.props, ...testCase.attrs }
  const slot = testCase.slot ?? (() => 'text')
  const app = createApp(buffer
    ? defineComponent({
        ssrRender: (_ctx: unknown, push: (item: unknown) => void, parent: ComponentInternalInstance) => {
          push('<div>')
          push(ssrRenderNuxtLink(Link as any, props, { default: testCase.slot ?? ((_: unknown, push?: (item: string) => void) => push ? push('text') : 'text') } as any, parent))
          push('</div>')
        },
      })
    : defineComponent({
        setup: () => () => h('div', [h(Link as any, props, slot)]),
      }))
  app.use(router)
  ;(app as unknown as { $nuxt: typeof nuxtApp }).$nuxt = nuxtApp

  return renderToString(app)
}

// Server-rendered internal links bypass `<RouterLink>`, so the two paths must produce identical
// markup (apart from an empty `class`) or the client would fail to hydrate the anchor.
const cases: Case[] = [
  { name: 'renders an inactive link' },
  { name: 'renders an active parent link', props: { to: '/parent' }, at: '/parent/child/1' },
  { name: 'renders an exact active link', props: { to: '/parent' }, at: '/parent' },
  { name: 'renders an active leaf link', props: { to: '/parent/child/1' }, at: '/parent/child/1' },
  { name: 'distinguishes links differing only by params', props: { to: '/parent/child/1' }, at: '/parent/child/2' },
  { name: 'renders a link omitting an optional param as active', props: { to: '/parent/child' }, at: '/parent/child/1' },
  { name: 'resolves an aliased route', props: { to: '/aliased/1' }, at: '/named/1' },
  { name: 'resolves a named route object', props: { to: { name: 'named', params: { id: '2' } } } },
  { name: 'resolves a route object with query and hash', props: { to: { path: '/query', query: { a: 'b c' }, hash: '#h' } } },
  { name: 'encodes an unencoded path', props: { to: '/parent/child/a b' } },
  { name: 'renders an empty `to`', props: {} },
  { name: 'applies `rel`', props: { to: '/parent', rel: 'nofollow' } },
  { name: 'merges fallthrough attributes', props: { to: '/parent' }, attrs: { 'class': 'user', 'id': 'x', 'data-foo': '1' }, at: '/parent' },
  { name: 'applies the `activeClass` prop', props: { to: '/parent', activeClass: 'on' }, at: '/parent' },
  { name: 'applies the `exactActiveClass` prop', props: { to: '/parent', exactActiveClass: 'exact-on' }, at: '/parent' },
  { name: 'applies `activeClass` from options', options: { activeClass: 'opt-on' }, props: { to: '/parent' }, at: '/parent' },
  { name: 'applies active classes from router options', routerOptions: { linkActiveClass: 'r-on', linkExactActiveClass: 'r-exact-on' }, props: { to: '/parent' }, at: '/parent' },
  { name: 'applies `ariaCurrentValue`', props: { to: '/parent', ariaCurrentValue: 'step' }, at: '/parent' },
  { name: 'applies equal active classes to an active parent link', props: { to: '/parent', activeClass: 'on', exactActiveClass: 'on' }, at: '/parent/child/1' },
  { name: 'applies equal active classes to an exact active link', props: { to: '/parent', activeClass: 'on', exactActiveClass: 'on' }, at: '/parent' },
  { name: 'applies kebab-case props', props: { 'to': '/parent', 'active-class': 'on', 'exact-active-class': 'exact-on', 'aria-current-value': 'step' }, at: '/parent' },
  { name: 'merges a fallthrough `class` and `style`', props: { to: '/parent' }, attrs: { class: 'user', style: { color: 'red' } }, at: '/parent' },
  { name: 'appends a trailing slash', options: { trailingSlash: 'append' }, props: { to: '/parent' } },
  { name: 'removes a trailing slash', props: { to: '/parent/', trailingSlash: 'remove' } },
  { name: 'passes slot props', props: { to: '/parent' }, at: '/parent', slot: (p: any) => h('span', { 'class': [p.isActive && 'a', p.isExactActive && 'ea'], 'data-href': p.href, 'data-path': p.route.path }, 'x') },
  { name: 'renders a multi-node slot', props: { to: '/parent' }, slot: () => [h('span', 'a'), h('span', 'b')] },
  { name: 'renders an empty slot', props: { to: '/parent' }, slot: () => [] },
]

const serializeSlotProps = (p: any) => h('a', {
  'data-props': JSON.stringify({
    href: p.href,
    route: p.route && { href: p.route.href, fullPath: p.route.fullPath, name: p.route.name, params: p.route.params, query: p.route.query, hash: p.route.hash, matched: p.route.matched.length },
    isActive: p.isActive,
    isExactActive: p.isExactActive,
    rel: p.rel,
    target: p.target,
    isExternal: p.isExternal,
    prefetched: p.prefetched,
    functions: [typeof p.navigate, typeof p.prefetch, typeof p.shouldPrefetch],
  }),
}, 'x')

const customCases: Case[] = [
  { name: 'renders an inactive link', props: { to: '/parent' } },
  { name: 'renders an empty `to`', props: {} },
  { name: 'renders an active parent link', props: { to: '/parent' }, at: '/parent/child/1' },
  { name: 'renders an exact active link', props: { to: '/parent' }, at: '/parent' },
  { name: 'renders an active leaf link', props: { to: '/parent/child/1' }, at: '/parent/child/1' },
  { name: 'distinguishes links differing only by params', props: { to: '/parent/child/1' }, at: '/parent/child/2' },
  { name: 'renders a link omitting an optional param as active', props: { to: '/parent/child' }, at: '/parent/child/1' },
  { name: 'resolves an aliased route', props: { to: '/aliased/1' }, at: '/named/1' },
  { name: 'resolves a named route object', props: { to: { name: 'named', params: { id: '2' } } } },
  { name: 'resolves a route object with query and hash', props: { to: { path: '/query', query: { a: 'b c' }, hash: '#h' } }, at: '/query?a=b%20c#h' },
  { name: 'resolves a relative path', props: { to: 'child/1' }, at: '/parent/' },
  { name: 'encodes an unencoded path', props: { to: '/parent/child/a b' } },
  { name: 'appends a trailing slash', options: { trailingSlash: 'append' }, props: { to: '/parent' }, at: '/parent' },
  { name: 'removes a trailing slash', props: { to: '/parent/', trailingSlash: 'remove' }, at: '/parent' },
  { name: 'passes `rel`', props: { to: '/parent', rel: 'nofollow' } },
  { name: 'passes `noRel`', options: { externalRelAttribute: 'opt-rel' }, props: { to: '/parent', noRel: true } },
  { name: 'passes `externalRelAttribute` from options', options: { externalRelAttribute: 'opt-rel' }, props: { to: '/parent' } },
  { name: 'passes a `_self` target', props: { to: '/parent', target: '_self' } },
  { name: 'ignores `replace` and active classes', options: { activeClass: 'opt-on' }, props: { to: '/parent', replace: true, activeClass: 'on', exactActiveClass: 'exact-on' }, at: '/parent' },
  { name: 'falls through attributes to the slot root', props: { to: '/parent' }, attrs: { 'class': 'user', 'data-foo': '1' } },
  { name: 'renders a multi-node slot', props: { to: '/parent' }, slot: () => [h('span', 'a'), h('span', 'b')] },
  { name: 'renders a text slot', props: { to: '/parent' }, slot: () => 'text' },
  { name: 'renders an empty slot', props: { to: '/parent' }, slot: () => [] },
]

describe('nuxt-link ssr', () => {
  it('uses the parent scope when rendering outside the current instance', () => {
    const parent = { type: { __scopeId: 'data-v-parent' } } as unknown as ComponentInternalInstance
    const link = { __ssrLink: () => ({ attrs: () => ({ href: '/about' }), link: {} }) }
    const slots = { default: (_props: unknown, push: (html: string) => void) => push('About') }

    expect(ssrRenderNuxtLink(link as any, { to: '/about' }, slots as any, parent)).toBe('<a href="/about" data-v-parent>About</a>')
  })

  it.each([
    { name: 'unscoped outlet', ownerScopeId: 'data-v-owner', outletScopeId: undefined, slotted: false },
    { name: 'scoped outlet without :slotted', ownerScopeId: 'data-v-owner', outletScopeId: 'data-v-outlet', slotted: false },
    { name: 'scoped outlet with :slotted', ownerScopeId: 'data-v-owner', outletScopeId: 'data-v-outlet', slotted: true },
    { name: 'unscoped owner in scoped outlet without :slotted', ownerScopeId: undefined, outletScopeId: 'data-v-outlet', slotted: false },
  ])('preserves owner scope on the fast path through $name', async ({ ownerScopeId, outletScopeId, slotted }) => {
    const setup = vi.fn((_props: unknown, { slots }: { slots: any }) => () => h('a', { href: '/about' }, slots.default?.()))
    const Link = Object.assign(defineComponent({ props: ['to'], setup }), {
      __ssrLink: () => ({ attrs: () => ({ href: '/about' }), link: {} }),
    })

    const Outlet = defineComponent({
      ...(outletScopeId ? { __scopeId: outletScopeId } : {}),
      ssrRender (ctx: any, push: any, parent: ComponentInternalInstance) {
        push('<div>')
        ssrRenderSlot(ctx.$slots, 'default', {}, null, push, parent, slotted ? `${outletScopeId}-s` : undefined)
        push('</div>')
      },
    })

    function render (optimized: boolean) {
      const Owner = defineComponent({
        ...(ownerScopeId ? { __scopeId: ownerScopeId } : {}),
        ssrRender (_ctx: unknown, push: any, parent: ComponentInternalInstance) {
          push(ssrRenderComponent(Outlet, null, {
            default: withCtx((_props: unknown, slotPush: any, slotParent: ComponentInternalInstance, slotScopeId: string) => {
              const renderLink = optimized ? ssrRenderNuxtLink : ssrRenderComponent
              slotPush(renderLink(Link as any, { to: '/about' }, {
                default: withCtx((_: unknown, linkPush: any, _linkParent: ComponentInternalInstance, innerScopeId: string) => {
                  if (linkPush) {
                    linkPush(`<span${ownerScopeId ? ' ' + ownerScopeId : ''}${innerScopeId}>About</span>`)
                  } else {
                    return [h('span', 'About')]
                  }
                }),
                _: 1,
              } as any, slotParent, slotScopeId))
            }),
            _: 1,
          } as any, parent))
        },
      })
      return renderToString(createApp(Owner))
    }

    const reference = await render(false)
    const anchor = reference.match(/<a\b[^>]*>/)?.[0]
    expect(anchor).toBeDefined()
    if (ownerScopeId) { expect(anchor).toContain(` ${ownerScopeId}`) }
    if (outletScopeId) { expect(anchor).not.toMatch(new RegExp(` ${outletScopeId}(?:\\s|>)`)) }
    if (slotted) { expect(anchor).toContain(` ${outletScopeId}-s`) }
    setup.mockClear()
    const optimized = await render(true)
    expect(optimized).toBe(reference)
    expect(setup).not.toHaveBeenCalled()
  })

  it('preserves scope when an async sibling restores currentInstance during SSR', async () => {
    const { withAsyncContext } = vue as unknown as { withAsyncContext: (fn: () => Promise<unknown>) => [Promise<unknown>, () => void] }
    const Link = Object.assign(defineComponent({
      props: ['to'],
      setup: () => () => h('a', { href: '/about' }, 'About'),
    }), {
      __ssrLink: () => ({ attrs: () => ({ href: '/about' }), link: {} }),
    })

    const AsyncSibling = defineComponent({
      __scopeId: 'data-v-sibling',
      async setup () {
        let __temp: any, __restore: () => void
        for (let i = 0; i < 3; i++) {
          ;[__temp, __restore] = withAsyncContext(() => Promise.resolve())
          await __temp
          __restore()
        }
        return {}
      },
      ssrRender (_ctx: unknown, push: (html: string) => void) {
        push('<span></span>')
      },
    })

    const Outlet = defineComponent({
      __scopeId: 'data-v-outlet',
      ssrRender (ctx: any, push: any, parent: ComponentInternalInstance) {
        push('<div>')
        ssrRenderSlot(ctx.$slots, 'default', {}, null, push, parent)
        push('</div>')
      },
    })

    function render (optimized: boolean) {
      const renderLink = optimized ? ssrRenderNuxtLink : ssrRenderComponent
      const ChildLinks = defineComponent({
        __scopeId: 'data-v-child',
        async setup () {
          const [__temp, __restore] = withAsyncContext(() => Promise.resolve())
          await __temp
          __restore()
          return {}
        },
        ssrRender (_ctx: unknown, push: any, parent: ComponentInternalInstance) {
          push(renderLink(Link as any, { to: '/about' }, {
            default: (_: unknown, linkPush: any) => linkPush ? linkPush('About') : ['About'],
          } as any, parent))
          push(ssrRenderComponent(Outlet, null, {
            default: withCtx((_props: unknown, slotPush: any, slotParent: ComponentInternalInstance, slotScopeId: string) => {
              slotPush(renderLink(Link as any, { to: '/about' }, {
                default: (_: unknown, linkPush: any) => linkPush ? linkPush('About') : ['About'],
              } as any, slotParent, slotScopeId))
            }),
            _: 1,
          } as any, parent))
        },
      })

      const App = defineComponent({
        ssrRender (_ctx: unknown, push: any, parent: ComponentInternalInstance) {
          push('<div>')
          push(ssrRenderComponent(AsyncSibling, null, null, parent))
          push(ssrRenderComponent(ChildLinks, null, null, parent))
          push('</div>')
        },
      })

      return renderToString(createApp(App))
    }

    const reference = await render(false)
    expect(reference).toContain('<a href="/about" data-v-child>About</a>')
    expect(reference).not.toContain('data-v-sibling')
    expect(await render(true)).toBe(reference)
  })

  for (const testCase of cases) {
    it(testCase.name, async () => {
      const viaRouterLink = (await renderLink(testCase, false)).replaceAll(' class=""', '')
      const viaServerPath = await renderLink(testCase, true)
      expect(viaServerPath).toBe(viaRouterLink)
      expect(await renderLink(testCase, true, true)).toBe(viaRouterLink)
    })
  }

  it('resolves an internal download link against the app base', async () => {
    nuxtApp.$config.app.baseURL = '/app/'
    try {
      const html = await renderLink({ name: 'internal download link', props: { to: '/report.pdf', download: '' } }, true)
      expect(html).toContain('href="/app/report.pdf"')
      expect(html).toContain('download')
    } finally {
      nuxtApp.$config.app.baseURL = '/'
    }
  })

  it('resolves a download link without the hash-history prefix', async () => {
    nuxtApp.$config.app.baseURL = '/app/'
    try {
      const hashHistory = { ...createMemoryHistory(), createHref: (to: string) => '#' + to }
      const html = await renderLink({ name: 'hash-mode download', props: { to: '/report.pdf', download: '' }, routerOptions: { history: hashHistory } }, true)
      expect(html).toContain('href="/app/report.pdf"')
      expect(html).not.toContain('#/report.pdf')
    } finally {
      nuxtApp.$config.app.baseURL = '/'
    }
  })

  it.each([
    { trailingSlash: 'append', to: { name: 'named', params: { id: '2' } }, href: '/named/2/' },
    { trailingSlash: 'append', to: { path: '/query', query: { a: 'b' }, hash: '#h' }, href: '/query/?a=b#h' },
    { trailingSlash: 'append', to: { query: { a: 'b' } }, at: '/parent', href: '/parent/?a=b' },
    { trailingSlash: 'remove', to: { query: { a: 'b' } }, at: '/parent/', href: '/parent?a=b' },
    { trailingSlash: undefined, to: '/parent/', href: '/parent/' },
  ])('applies `trailingSlash: $trailingSlash` to $to', async ({ trailingSlash, to, at, href }) => {
    const testCase = { name: 'trailing slash', options: { trailingSlash }, props: { to }, at }
    for (const html of [await renderLink(testCase, false), await renderLink(testCase, true), await renderLink(testCase, true, true)]) {
      expect(html).toContain(`href="${href}"`)
    }
  })

  it('renders a render-function slot once', async () => {
    const slot = vi.fn(() => 'text')
    await renderLink({ name: 'slot', props: { to: '/parent' }, slot }, true, true)
    expect(slot).toHaveBeenCalledOnce()
  })

  it('renders an internal link without the Nuxt instance during the render', async () => {
    const testCase = { name: 'no instance at render', props: { to: '/parent' } }
    for (const html of [await renderLink(testCase, true), await renderLink(testCase, true, true)]) {
      expect(html).toContain('<a href="/parent">text</a>')
    }
  })

  it('marks an internal link for island navigation', async () => {
    nuxtApp.ssrContext.islandContext = {}
    try {
      const prefetched = { name: 'island link', props: { to: '/parent', prefetchOn: 'visibility' } }
      for (const html of [
        await renderLink(prefetched, true),
        await renderLink(prefetched, true, true),
        await renderLink({ ...prefetched, attrs: { id: 'x' } }, true, true),
      ]) {
        expect(html).toContain('data-internal="prefetch"')
      }
    } finally {
      delete nuxtApp.ssrContext.islandContext
    }
  })

  describe('custom', () => {
    for (const { props, slot, ...testCase } of customCases) {
      it(testCase.name, async () => {
        const customCase = { ...testCase, props: { ...props, custom: true }, slot: slot ?? serializeSlotProps }
        const viaRouterLink = await renderLink(customCase, false)
        const viaServerPath = await renderLink(customCase, true)
        expect(viaServerPath).toBe(viaRouterLink)
      })
    }
  })
})
