// @vitest-environment happy-dom
import { afterEach, describe, expect, it, vi } from 'vitest'
import { Suspense, createApp, createSSRApp, defineComponent, h, nextTick, shallowRef } from 'vue'

import { type IslandComponentMarker, encodeMarker } from '../src/islands-v2/runtime/utils/markers.ts'
import type { RemoteIsland } from '../src/islands-v2/runtime/vnode/dom-walker.ts'
import { domToVNode } from '../src/islands-v2/runtime/vnode/dom-to-vnode.ts'
import { htmlToVNode } from '../src/islands-v2/runtime/vnode/html-to-vnode.ts'

const { config, importFn, remoteImports } = vi.hoisted(() => ({ config: { remote: false }, importFn: vi.fn(), remoteImports: [] as string[] }))

vi.mock('#islands-v2-manifest', () => ({ importFn }))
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
