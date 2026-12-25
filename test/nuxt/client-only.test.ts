import { describe, expect, it } from 'vitest'
import type { ComponentOptions } from 'vue'
import { Suspense, createSSRApp, defineComponent, h, ref, toDisplayString, useAttrs, vShow, withDirectives } from 'vue'
import { renderToString } from 'vue/server-renderer'
import { SlotFlags } from '@vue/shared'
import { mountSuspended } from '@nuxt/test-utils/runtime'
import { flushPromises, mount } from '@vue/test-utils'

import { createClientOnly } from '../../packages/nuxt/src/app/components/client-only'
import { createClientPage } from '../../packages/nuxt/src/components/runtime/client-component'
import ServerPlaceholder from '../../packages/nuxt/src/app/components/server-placeholder'
import { clearNuxtData, useAsyncData } from '#app/composables/asyncData'
import { useNuxtApp } from '#app/nuxt'
import { ClientOnly } from '#components'

describe('client pages', () => {
  it('should render without a wrapper', async () => {
    const { resolve, wrapper } = createWrappedClientPage()
    expect(wrapper.html()).toMatchInlineSnapshot(`
      "<div>
        <div id="fallback">loading</div>
      </div>"
    `)
    resolve()
    await flushPromises()
    expect(wrapper.html()).toMatchInlineSnapshot(`
      "<div>
        <div id="async">async resolved</div>
      </div>"
    `)
  })

  it('createClient should retrieve attributes with useAttrs()', () => {
    const wrapper = mount(createClientOnly(Client as ComponentOptions), {
      attrs: {
        id: 'client',
      },
    })

    expect(wrapper.html()).toMatchInlineSnapshot(`
      "<div id="client">{
        "id": "client"
        }</div>"
    `)
  })

  it('should be suspensed when out of hydration', async () => {
    const { resolve, wrapper } = createWrappedClientPage()

    await flushPromises()
    expect(wrapper.find('#fallback').exists()).toBe(true)
    expect(wrapper.find('#async').exists()).toBe(false)

    resolve!()
    await flushPromises()
    expect(wrapper.find('#async').exists()).toBe(true)
    expect(wrapper.find('#fallback').exists()).toBe(false)
  })
})

describe('client-only', () => {
  it('should render its children', async () => {
    const component = defineComponent({
      setup () {
        return () => h(ClientOnly, {}, {
          default: () => h('div', {}, 'client-only'),
        })
      },
    })
    const wrapper = await mountSuspended(component)
    expect(wrapper.html()).toMatchInlineSnapshot(`"<div>client-only</div>"`)
  })

  it('should support inherited attributes', async () => {
    const component = defineComponent({
      setup () {
        return () => h(ClientOnly, { class: 'test', id: 'test' }, {
          default: () => h('div', {}, 'client-only'),
        })
      },
    })
    const wrapper = await mountSuspended(component)
    expect(wrapper.html()).toMatchInlineSnapshot(`"<div class="test" id="test">client-only</div>"`)
  })

  it('should render a fallback slot that accepts ssr render arguments on the server', async () => {
    const fallback = (_props: unknown, push?: unknown) => push ? (push as (html: string) => void)('<b>push</b>') : [h('i', 'vnode')]
    const app = createSSRApp(defineComponent({
      setup: () => () => h(ClientOnly, {}, { fallback, _: SlotFlags.STABLE }),
    }))
    expect(await renderToString(app)).toBe('<!--[--><i>vnode</i><!--]-->')
  })
})

describe('client-only SSR fallback tag', () => {
  const renderFallback = (props: Record<string, unknown>) => {
    const app = createSSRApp(defineComponent({
      setup: () => () => h(ClientOnly, props, { default: () => [] }),
    }))
    return renderToString(app)
  }

  it('renders a valid `fallbackTag` verbatim', async () => {
    expect(await renderFallback({ fallbackTag: 'div', fallback: 'x' })).toBe('<div>x</div>')
    expect(await renderFallback({ fallbackTag: 'section', fallback: 'x' })).toBe('<section>x</section>')
    expect(await renderFallback({ fallbackTag: 'my-element', fallback: 'x' })).toBe('<my-element>x</my-element>')
  })

  it('replaces a malicious `fallbackTag` with `span`', async () => {
    expect(await renderFallback({ fallbackTag: 'img src=x onerror=alert(1)', fallback: 'x' })).toBe('<span>x</span>')
    expect(await renderFallback({ fallbackTag: '<script>', fallback: 'x' })).toBe('<span>x</span>')
  })

  it('falls back to `span` when `fallbackTag` is empty or undefined', async () => {
    expect(await renderFallback({ fallback: 'x' })).toBe('<span>x</span>')
    expect(await renderFallback({ fallbackTag: '', fallback: 'x' })).toBe('<span>x</span>')
  })

  it('also sanitises `placeholderTag`', async () => {
    expect(await renderFallback({ placeholderTag: 'aside', placeholder: 'x' })).toBe('<aside>x</aside>')
    expect(await renderFallback({ placeholderTag: 'img src=x onerror=alert(1)', placeholder: 'x' })).toBe('<span>x</span>')
  })
})

describe('createClientOnly', () => {
  it('should not inherit attributes if disabled', async () => {
    const NonInherited = createClientOnly({
      inheritAttrs: false,
      setup: () => () => h('div', 'foo'),
    })
    const component = defineComponent({
      setup () {
        return () => h(NonInherited, { class: 'test', id: 'test' })
      },
    })
    const wrapper = await mountSuspended(component)
    expect(wrapper.html()).toMatchInlineSnapshot(`"<div>foo</div>"`)
  })
})

describe('createClientOnly - interaction', () => {
  it('preserves reactivity and exposes methods through a template ref', async () => {
    const Inner = defineComponent({
      setup (_props, { expose }) {
        const count = ref(0)
        expose({ add: () => count.value++ })
        return () => h('div', { class: 'count' }, count.value)
      },
    })
    const Wrapped = createClientOnly(Inner)
    const inner = ref<{ add: () => void }>()
    const wrapper = mount(defineComponent({
      setup: () => () => h(Wrapped, { ref: inner }),
    }))
    await flushPromises()

    expect(wrapper.find('.count').text()).toBe('0')
    inner.value!.add()
    await flushPromises()
    expect(wrapper.find('.count').text()).toBe('1')
  })

  it('reacts to its own internal state after mounting', async () => {
    const Inner = defineComponent({
      setup () {
        const count = ref(0)
        return () => h('button', { class: 'count', onClick: () => count.value++ }, count.value)
      },
    })
    const Wrapped = createClientOnly(Inner)
    const wrapper = mount(defineComponent({
      setup: () => () => h('div', [h(Wrapped)]),
    }))
    await flushPromises()

    expect(wrapper.find('.count').text()).toBe('0')
    await wrapper.find('button').trigger('click')
    expect(wrapper.find('.count').text()).toBe('1')
  })

  it('stays rendered but hidden under a reactive `v-show`', async () => {
    const Inner = defineComponent({
      setup: () => () => h('div', { class: 'inner' }, 'content'),
    })
    const Wrapped = createClientOnly(Inner)
    const show = ref(false)
    const wrapper = mount(defineComponent({
      setup: () => () => withDirectives(h(Wrapped), [[vShow, show.value]]),
    }))
    await flushPromises()

    expect(wrapper.find('.inner').exists()).toBe(true)
    expect(wrapper.find('.inner').attributes('style')).toContain('display: none')

    show.value = true
    await flushPromises()
    expect(wrapper.find('.inner').attributes('style') ?? '').not.toContain('display: none')
  })
})

describe('ServerPlaceholder', () => {
  it('should render a comment', () => {
    const wrapper = mount(ServerPlaceholder)
    expect(wrapper.html()).toBe('<!--placeholder-->')
  })
})

describe('createClientOnly - placeholder during hydration', () => {
  it('should render a comment until mounted', async () => {
    const nuxtApp = useNuxtApp()
    nuxtApp.isHydrating = true

    try {
      const comp = defineComponent({
        setup: () => () => h('div', { id: 'real' }, 'real content'),
      })

      const ClientComp = createClientOnly(comp as ComponentOptions)
      const wrapper = mount(ClientComp)

      // Before onMounted fires, should show placeholder
      expect(wrapper.find('#real').exists()).toBe(false)
      expect(wrapper.html()).toBe('<!--placeholder-->')

      await flushPromises()
      expect(wrapper.find('#real').exists()).toBe(true)
      expect(wrapper.html()).toBe('<div id="real">real content</div>')
    } finally {
      nuxtApp.isHydrating = false
    }
  })
})

describe('createClientOnly - attrs during hydration', () => {
  it('should expose attrs in setup and apply them once mounted', async () => {
    const nuxtApp = useNuxtApp()
    nuxtApp.isHydrating = true

    try {
      let setupAttrs: Record<string, unknown> | undefined
      const ClientComp = createClientOnly(defineComponent({
        setup () {
          setupAttrs = { ...useAttrs() }
          return {}
        },
        render: () => h('div', 'content'),
      }) as ComponentOptions)
      const wrapper = mount(ClientComp, { attrs: { id: 'client' } })

      expect(setupAttrs).toEqual({ id: 'client' })
      expect(wrapper.html()).toBe('<!--placeholder-->')

      await flushPromises()
      expect(wrapper.html()).toBe('<div id="client">content</div>')
    } finally {
      nuxtApp.isHydrating = false
    }
  })

  it.each([
    ['directly', { inheritAttrs: false }],
    ['in a mixin', { mixins: [{ inheritAttrs: false }] }],
    ['in an extended component', { extends: { inheritAttrs: false } }],
  ])('should respect `inheritAttrs: false` declared %s', async (_, options) => {
    const nuxtApp = useNuxtApp()
    nuxtApp.isHydrating = true

    try {
      const wrapper = mount(createClientOnly({ ...options, render: () => h('div', 'content') }), { attrs: { id: 'client' } })
      await flushPromises()
      expect(wrapper.html()).toBe('<div>content</div>')
    } finally {
      nuxtApp.isHydrating = false
    }
  })
})

describe('createClientOnly - useAsyncData during hydration', () => {
  it('should immediately fetch awaited useAsyncData with server: false during hydration', async () => {
    const nuxtApp = useNuxtApp()
    const prevHydrating = nuxtApp.isHydrating
    const prevServerRendered = nuxtApp.payload.serverRendered
    nuxtApp.isHydrating = true
    nuxtApp.payload.serverRendered = true

    let wrapper: ReturnType<typeof mount> | undefined
    try {
      let valueAfterAwait: string | undefined
      const comp = defineComponent({
        async setup () {
          const { data } = await useAsyncData('client-only-hydration-test', () => Promise.resolve('fetched'), { server: false })
          valueAfterAwait = data.value
          return () => h('div', { id: 'data' }, data.value ?? '')
        },
      })

      const ClientComp = createClientOnly(comp as ComponentOptions)
      wrapper = mount(defineComponent({
        setup: () => () => h(Suspense, null, { default: () => h(ClientComp) }),
      }))
      await flushPromises()

      expect(valueAfterAwait).toBe('fetched')
    } finally {
      wrapper?.unmount()
      clearNuxtData('client-only-hydration-test')
      nuxtApp.isHydrating = prevHydrating
      nuxtApp.payload.serverRendered = prevServerRendered
    }
  })

  it('should immediately fetch awaited useAsyncData with server: false in a descendant during hydration', async () => {
    const nuxtApp = useNuxtApp()
    const prevHydrating = nuxtApp.isHydrating
    const prevServerRendered = nuxtApp.payload.serverRendered
    nuxtApp.isHydrating = true
    nuxtApp.payload.serverRendered = true

    let wrapper: ReturnType<typeof mount> | undefined
    try {
      let valueAfterAwait: string | undefined
      const Child = defineComponent({
        async setup () {
          const { data } = await useAsyncData('client-only-descendant-hydration-test', () => Promise.resolve('fetched'), { server: false })
          valueAfterAwait = data.value
          return () => h('div', { id: 'data' }, data.value ?? '')
        },
      })

      const ClientParent = createClientOnly(defineComponent({
        setup: () => () => h(Suspense, null, { default: () => h(Child) }),
      }) as ComponentOptions)

      wrapper = mount(ClientParent)
      await flushPromises()

      expect(valueAfterAwait).toBe('fetched')
    } finally {
      wrapper?.unmount()
      clearNuxtData('client-only-descendant-hydration-test')
      nuxtApp.isHydrating = prevHydrating
      nuxtApp.payload.serverRendered = prevServerRendered
    }
  })
})

const Client = defineComponent({
  name: 'TestClient',
  setup () {
    const attrs = useAttrs()
    return () => h('div', {}, toDisplayString(attrs))
  },
})

function createWrappedClientPage () {
  let resolve: () => void
  const promise = new Promise<void>((_resolve) => {
    resolve = _resolve
  })

  const comp = defineComponent({
    async setup () {
      await promise
      return () => h('div', { id: 'async' }, 'async resolved')
    },
  })

  const ClientPage = defineAsyncComponent(() => createClientPage(() => Promise.resolve(comp)))

  const wrapper = mount({
    setup () {
      return () => h('div', {}, [
        h(Suspense, {}, {
          default: () => h(ClientPage, {}),
          fallback: () => h('div', { id: 'fallback' }, 'loading'),
        }),
      ])
    },
  })

  return { resolve: resolve!, wrapper }
}
