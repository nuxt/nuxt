// @vitest-environment happy-dom
import { afterEach, describe, expect, it, vi } from 'vitest'
import { Suspense, Transition, TransitionGroup, createApp, createCommentVNode, createSSRApp, defineComponent, h, nextTick, reactive, renderSlot, shallowRef } from 'vue'
import type { Component, ComponentInternalInstance, Slots } from 'vue'
import { renderToString, ssrRenderSlot } from 'vue/server-renderer'

import { type IslandComponentMarker, createMarkerSet, encodeMarker } from '../src/islands-v2/runtime/utils/markers.ts'
import { ssrRenderClientComponent } from '../src/islands-v2/runtime/ssr/client-component.ts'
import { ssrRenderSlotInner as islandSsrRenderSlotInner } from '../src/islands-v2/runtime/ssr/slot.ts'
import { slotCallKey } from '../src/islands-v2/runtime/utils/slot-call-key.ts'
import type { RemoteIsland } from '../src/islands-v2/runtime/vnode/dom-walker.ts'
import { domToVNode } from '../src/islands-v2/runtime/vnode/dom-to-vnode.ts'
import { htmlToVNode } from '../src/islands-v2/runtime/vnode/html-to-vnode.ts'

const { config, importFn, remoteImports, unseenProps } = vi.hoisted(() => ({ config: { remote: false }, importFn: vi.fn(), remoteImports: [] as string[], unseenProps: vi.fn() }))

vi.mock('#islands-v2-manifest', () => ({ importFn, chunkPaths: {} }))
// The catalog loads as the production one here, whose reports carry no params.
vi.mock('../src/app/diagnostics/render.ts', async (original) => {
  const { renderDiagnostics } = await original<typeof import('../src/app/diagnostics/render.ts')>()
  return { renderDiagnostics: new Proxy(renderDiagnostics, { get: (target, code) => code === 'NUXT_E4033' ? unseenProps : Reflect.get(target, code) }) }
})
vi.mock('#build/nuxt.config.mjs', () => ({ get remoteComponentIslands () { return config.remote } }))
vi.mock('../src/islands-v2/runtime/utils/import-fn.ts', () => ({
  createRemoteImportFn: (source: string, paths: Record<string, string>) => (chunk: string) => {
    const url = source + paths[chunk]
    remoteImports.push(url)
    return Promise.resolve(defineComponent({ render: () => h('span', url) }))
  },
}))

const NONCE = 'abcdef0123456789abcdef01'

function islandHtml (chunk: string, body = '<button class="ssr-counter">Count: 12</button>'): string {
  return `<div class="wrap"><!--i:c:${NONCE}${encodeMarker([null, chunk, 'default'])}-->${body}<!--/i:c:${NONCE}--></div>`
}

async function flush () {
  for (let i = 0; i < 6; i++) {
    await new Promise(resolve => setTimeout(resolve, 0))
    await nextTick()
  }
}

describe('islands v2 loader fallback and slot cache', () => {
  afterEach(() => {
    vi.restoreAllMocks()
    importFn.mockReset()
    document.body.innerHTML = ''
  })

  it('preserves SSR DOM without hydration mismatches when a client chunk fails to load during hydration', async () => {
    importFn.mockRejectedValue(new Error('chunk 404'))
    const warnings: string[] = []
    const errors: unknown[] = []

    const container = document.createElement('div')
    container.innerHTML = islandHtml('/components/Missing.vue')
    document.body.append(container)
    const originalButton = container.querySelector('.ssr-counter')
    expect(originalButton).not.toBeNull()

    const app = createSSRApp({
      render: () => domToVNode(container.firstChild!, { nonce: NONCE }),
    })
    app.config.warnHandler = msg => warnings.push(msg)
    app.config.errorHandler = err => errors.push(err)
    app.mount(container)
    await flush()

    expect(errors).toHaveLength(1)
    expect(warnings).toEqual([])
    expect(container.querySelector('.ssr-counter')).toBe(originalButton)
    expect(container.querySelector('.ssr-counter')?.textContent).toBe('Count: 12')
    app.unmount()
  })

  it('renders the server HTML from the marker when a client chunk fails to load on client mount', async () => {
    importFn.mockRejectedValue(new Error('chunk 404'))
    const errors: unknown[] = []

    const container = document.createElement('div')
    document.body.append(container)

    const app = createApp({
      render: () => h(Suspense, null, {
        default: () => htmlToVNode(islandHtml('/components/Missing.vue', '<span class="ssr-text">Hello SSR</span>'), { nonce: NONCE }),
      }),
    })
    app.config.errorHandler = err => errors.push(err)
    app.mount(container)
    await flush()

    expect(errors).toHaveLength(1)
    expect(container.querySelector('.ssr-text')?.textContent).toBe('Hello SSR')
    app.unmount()
  })

  it('hydrates and mounts slots cleanly when the chunk loads', async () => {
    const Wrapper = defineComponent({
      render () {
        return h('section', { class: 'hydrated' }, this.$slots.default?.())
      },
    })
    importFn.mockResolvedValue(Wrapper)

    const html = `<div class="wrap"><!--i:c:${NONCE}${encodeMarker([null, '/components/Wrapper.vue', 'default', { default: '<p>slot body</p>' }])}--><section class="hydrated"><!--[--><p>slot body</p><!--]--></section><!--/i:c:${NONCE}--></div>`
    const container = document.createElement('div')
    container.innerHTML = html
    document.body.append(container)

    const warnings: string[] = []
    const app = createSSRApp({
      render: () => domToVNode(container.firstChild!, { nonce: NONCE }),
    })
    app.config.warnHandler = msg => warnings.push(msg)
    app.mount(container)
    await flush()

    expect(warnings).toEqual([])
    expect(container.querySelector('.hydrated p')?.textContent).toBe('slot body')
    app.unmount()
  })

  it('applies scope ids from the component marker on client mount', async () => {
    const Button = defineComponent({
      render () {
        return h('button', { class: 'scoped-btn' }, 'ok')
      },
    })
    importFn.mockResolvedValue(Button)

    const html = `<div class="wrap"><!--i:c:${NONCE}${encodeMarker([null, '/components/Button.vue', 'default', {}, 0, 'data-v-parent data-v-slot-s'])}--><button class="scoped-btn">ok</button><!--/i:c:${NONCE}--></div>`
    const container = document.createElement('div')
    document.body.append(container)

    const app = createApp({
      render: () => h(Suspense, null, {
        default: () => htmlToVNode(html, { nonce: NONCE }),
      }),
    })
    app.mount(container)
    await flush()

    const btn = container.querySelector('.scoped-btn')
    expect(btn?.hasAttribute('data-v-parent')).toBe(true)
    expect(btn?.hasAttribute('data-v-slot-s')).toBe(true)
    app.unmount()
  })

  it('does not pass new component props to the old component while switching chunks', async () => {
    const seenByA: unknown[] = []
    let resolveB!: (c: unknown) => void
    const CompA = defineComponent({
      props: { label: String },
      render () {
        seenByA.push(this.label)
        return h('span', { class: 'comp-a' }, this.label)
      },
    })
    const CompB = defineComponent({
      props: { label: String },
      render () {
        return h('span', { class: 'comp-b' }, this.label)
      },
    })
    importFn.mockImplementation((src: string) => src === '/A.vue' ? Promise.resolve(CompA) : new Promise((r) => { resolveB = r }))

    const { ref } = await import('vue')
    const currentHtml = ref(`<div class="wrap"><!--i:c:${NONCE}${encodeMarker([{ label: 'from-a' }, '/A.vue', 'default'])}--><span>a</span><!--/i:c:${NONCE}--></div>`)
    const container = document.createElement('div')
    document.body.append(container)

    const app = createApp({
      render: () => h(Suspense, null, {
        default: () => htmlToVNode(currentHtml.value, { nonce: NONCE }),
      }),
    })
    app.mount(container)
    await flush()
    expect(container.querySelector('.comp-a')?.textContent).toBe('from-a')

    currentHtml.value = `<div class="wrap"><!--i:c:${NONCE}${encodeMarker([{ label: 'from-b' }, '/B.vue', 'default'])}--><span>b</span><!--/i:c:${NONCE}--></div>`
    await flush()
    expect(seenByA).not.toContain('from-b')

    currentHtml.value = `<div class="wrap"><!--i:c:${NONCE}${encodeMarker([{ label: 'from-b-2' }, '/B.vue', 'default'])}--><span>b2</span><!--/i:c:${NONCE}--></div>`
    await flush()
    expect(seenByA).not.toContain('from-b-2')

    resolveB(CompB)
    await flush()
    expect(container.querySelector('.comp-b')?.textContent).toBe('from-b-2')
    app.unmount()
  })

  it('preserves SVG element names and namespaces in a client component slot', async () => {
    const Group = defineComponent({
      render () { return h('g', null, this.$slots.default?.()) },
    })
    importFn.mockResolvedValue(Group)
    const data = [null, '/Group.vue', 'default', {
      default: '<linearGradient id="slot-gradient"><stop offset="0" /></linearGradient>',
    }]
    const html = `<svg><!--i:c:${NONCE}${encodeMarker(data)}--><g></g><!--/i:c:${NONCE}--></svg>`
    const container = document.createElement('div')
    document.body.append(container)
    const app = createApp({
      render: () => h(Suspense, null, {
        default: () => htmlToVNode(html, { nonce: NONCE }),
      }),
    })
    try {
      app.mount(container)
      await flush()
      const gradient = container.querySelector('#slot-gradient')
      expect(gradient).not.toBeNull()
      expect(gradient!.localName).toBe('linearGradient')
      expect(gradient!.namespaceURI).toBe('http://www.w3.org/2000/svg')
      expect(gradient!.firstElementChild!.namespaceURI).toBe('http://www.w3.org/2000/svg')
    } finally {
      app.unmount()
    }
  })
})

describe('islands v2 loader slot calls', () => {
  type Push = (item: unknown) => void
  type IslandSlot = (props: any, push?: Push) => unknown
  const order = shallowRef<string[]>([])
  const List = defineComponent({
    name: 'List',
    ssrRender (ctx: any, push: Push, parent: ComponentInternalInstance) {
      push('<ul>')
      for (const item of order.value) { ssrRenderSlot(ctx.$slots, 'item', { item }, () => push('<i>none</i>'), push as any, parent) }
      push('</ul>')
    },
    render () {
      return h('ul', order.value.map(item => renderSlot(this.$slots, 'item', { item }, () => [h('i', 'none')])))
    },
  })
  const Box = defineComponent({ setup: (_, { slots }) => () => h('section', slots.default?.()) })

  afterEach(() => {
    vi.unstubAllGlobals()
    unseenProps.mockClear()
    importFn.mockReset()
    document.body.innerHTML = ''
  })

  it('hydrates each call with the HTML of its slot props, and renders the fallback of an empty or unseen call', async () => {
    vi.stubGlobal('__TEST_DEV__', true)
    order.value = ['A', 'B', 'E']
    const { html, tuple } = await serverIsland(List, { item: (props, push) => push!(props.item === 'E' ? '<!---->' : `<b>${props.item}</b>`) })
    expect(tuple).toEqual([null, '/T.vue', 'default', {}, 0, null, { item: [slotCallKey({ item: 'E' })] }])
    const { container, warnings, app, nodes } = await hydrate(html)
    const ul = container.querySelector('ul')!
    expect(warnings).toEqual([])
    expect([...ul.childNodes]).toEqual(nodes)
    expect(ul.textContent).toBe('ABnone')
    expect(unseenProps).not.toHaveBeenCalled()

    order.value = ['B', 'A', 'C', 'D']
    await flush()
    expect(ul.textContent).toBe('BAnonenone')
    expect(unseenProps.mock.calls).toEqual([[{ slot: 'item', name: 'List' }]])
    app.unmount()
  })

  // `.slots` captures the HTML of a slot the server did not render, and older markers hold every slot's HTML.
  it('renders slot HTML from the marker for props without a call, leaving the calls of a nested `v-load-client` component to it', async () => {
    order.value = ['A', 'B']
    const box = `<!--i:c:${NONCE}${encodeMarker([null, '/Box.vue', 'default'])}--><section>${call('<u>inner</u>', {}, 'default')}</section><!--/i:c:${NONCE}-->`
    const html = `<div class="wrap"><!--i:c:${NONCE}${encodeMarker([null, '/T.vue', 'default', { item: '<b>m</b>' }])}--><ul><!--[-->${call(`<b>A</b>${box}`, { item: 'A' })}<!--]--><!--[--><b>m</b><!--]--></ul><!--/i:c:${NONCE}--></div>`
    const { container, warnings, app } = await hydrate(html)
    expect(warnings).toEqual([])
    expect(container.innerHTML).toBe(html)
    expect(unseenProps).not.toHaveBeenCalled()
    app.unmount()
  })

  it('gives a mounted client half the slot calls of the server half', async () => {
    order.value = ['B', 'A']
    const calls = call('<b>A</b>', { item: 'A' }) + call('<b>B</b>', { item: 'B' })
    const { container, app } = await hydrate(`<div class="wrap"><!--i:c:${NONCE}${encodeMarker([null, '/T.vue', 'default', {}, 1])}--><!--[--><ol>${calls}</ol><!--]--><!--/i:c:${NONCE}--></div>`)
    expect(container.querySelector('ol')).toBeNull()
    expect(container.querySelector('ul')!.textContent).toBe('BA')
    app.unmount()
  })

  // Each slot the server called exists on the client, even when no call left HTML.
  it.each<[string, Component, Record<string, IslandSlot>]>([
    ['`v-if` empty content checked with `$slots`', defineComponent({
      ssrRender (ctx: any, push: Push, parent: ComponentInternalInstance) {
        push('<div>')
        if (ctx.$slots.x) {
          push('<p>has</p>')
          ssrRenderSlot(ctx.$slots, 'x', {}, null, push as any, parent)
        }
        push('</div>')
      },
      render () {
        return h('div', this.$slots.x ? [h('p', 'has'), renderSlot(this.$slots, 'x')] : [])
      },
    }), { x: (_, push) => push ? push('<!---->') : [createCommentVNode('v-if')] }],
    ['a render function calling a slot without rendering it', defineComponent({
      render () {
        this.$slots.x?.()
        return h('p', this.$slots.x ? 'has' : 'none')
      },
    }), { x: () => [h('b', 'x')] }],
  ])('keeps a slot whose only call left no HTML, for %s', async (_, target, slots) => {
    const { html, tuple } = await serverIsland(target, slots)
    expect(tuple).toEqual([null, '/T.vue', 'default', {}, 0, null, { x: [''] }])
    const { container, warnings, app } = await hydrate(html, target)
    expect(warnings).toEqual([])
    expect(container.querySelector('.wrap')!.textContent).toBe('has')
    expect(unseenProps).not.toHaveBeenCalled()
    app.unmount()
  })

  it.each([
    ['Transition', (slots: Slots) => h('div', [h(Transition, null, () => slots.default?.())])],
    ['TransitionGroup', (slots: Slots) => h(TransitionGroup, { tag: 'div' }, () => [renderSlot(slots, 'default')])],
  ])('hydrates a `<slot>` alone in a `<%s>` from the marker HTML, without slot call comments', async (_, wrap) => {
    const Target = defineComponent({
      ssrRender (ctx: any, push: Push, parent: ComponentInternalInstance) {
        push('<div>')
        islandSsrRenderSlotInner(ctx.$slots, 'default', {}, null, push as any, parent, undefined, true)
        push('</div>')
      },
      render () {
        return wrap(this.$slots)
      },
    })
    const { html, tuple } = await serverIsland(Target, { default: (_, push) => push!('<p>in</p>') })
    expect(tuple).toEqual([null, '/T.vue', 'default', { default: '<p>in</p>' }])
    expect(html).not.toContain('i:v:')
    const { container, warnings, app } = await hydrate(html, Target)
    // Slot HTML renders as static nodes, which `<Transition>` warns it cannot animate.
    expect(warnings.filter(message => /hydration/i.test(message))).toEqual([])
    expect(container.querySelector('p')!.textContent).toBe('in')
    app.unmount()
  })

  it('does not track nested slot props through the call key', async () => {
    const state = reactive({ item: { label: 'A', meta: { n: 1 } } })
    let renders = 0
    const Row = defineComponent({
      setup: (_, { slots }) => () => {
        renders++
        return h('div', slots.item?.({ item: state.item }))
      },
    })
    const { container, app } = await hydrate(`<div class="wrap"><!--i:c:${NONCE}${encodeMarker([null, '/Row.vue', 'default'])}--><div>${call('<b>A</b>', { item: { label: 'A', meta: { n: 1 } } })}</div><!--/i:c:${NONCE}--></div>`, Row)
    expect(container.querySelector('b')?.textContent).toBe('A')
    state.item.meta.n++
    await flush()
    expect(renders).toBe(1)
    app.unmount()
  })

  function call (html: string, props: Record<string, unknown>, name = 'item'): string {
    return `<!--i:v:${NONCE}${encodeMarker([name, slotCallKey(props)])}-->${html}<!--/i:v:${NONCE}-->`
  }

  async function serverIsland (target: Component, slots: Record<string, IslandSlot>) {
    const islands = { markers: createMarkerSet(NONCE), nested: new Set<string>(), chunks: {} }
    const Root = defineComponent({
      ssrRender (_ctx: unknown, push: Push, parent: ComponentInternalInstance) {
        push('<div class="wrap">')
        push(ssrRenderClientComponent(target, null, { ...slots, _: 1 } as any, parent, { chunk: '/T.vue' }))
        push('</div>')
      },
    })
    const html = await renderToString(createSSRApp(Root), { islands })
    return { html, tuple: JSON.parse(html.match(new RegExp(`<!--i:c:${NONCE}(.*?)-->`))![1]!) as unknown[] }
  }

  async function hydrate (html: string, target?: Component) {
    // Without a target, `/Box.vue` loads `Box` and any other chunk loads `List`.
    importFn.mockImplementation((chunk: string) => Promise.resolve(target ?? (chunk === '/Box.vue' ? Box : List)))
    const container = document.createElement('div')
    container.innerHTML = html
    document.body.append(container)
    const nodes = [...container.querySelector('ul')?.childNodes ?? []]
    const warnings: string[] = []
    const app = createSSRApp({ render: () => domToVNode(container.firstChild!, { nonce: NONCE }) })
    app.config.warnHandler = msg => warnings.push(msg)
    app.mount(container)
    await flush()
    return { container, warnings, app, nodes }
  }
})

describe('islands v2 loader for remote islands', () => {
  afterEach(() => {
    config.remote = false
    remoteImports.length = 0
  })

  it('loads a component again when its chunk ref resolves to another URL', async () => {
    config.remote = true
    const { default: Loader } = await import('../src/islands-v2/runtime/loader.ts')
    const data = shallowRef<IslandComponentMarker>([null, 'ref', 'default'])
    const remote = shallowRef<RemoteIsland>({ source: 'https://remote.test', chunks: { ref: '/_nuxt/a.js', other: '/_nuxt/x.js' } })
    const el = document.createElement('div')
    const app = createApp({ render: () => h(Loader, { data: data.value, nonce: NONCE, remote: remote.value, fallback: h('i') }) })
    app.mount(el)
    await vi.waitFor(() => expect(el.innerHTML).toBe('<span>https://remote.test/_nuxt/a.js</span>'))

    data.value = [null, 'ref', 'default']
    remote.value = { source: 'https://remote.test', chunks: { ref: '/_nuxt/a.js', other: '/_nuxt/y.js' } }
    await nextTick()
    expect(remoteImports).toEqual(['https://remote.test/_nuxt/a.js'])

    data.value = [null, 'ref', 'default']
    remote.value = { source: 'https://remote.test', chunks: { ref: '/_nuxt/b.js' } }
    await vi.waitFor(() => expect(el.innerHTML).toBe('<span>https://remote.test/_nuxt/b.js</span>'))
    expect(remoteImports).toEqual(['https://remote.test/_nuxt/a.js', 'https://remote.test/_nuxt/b.js'])
    app.unmount()
  })
})
