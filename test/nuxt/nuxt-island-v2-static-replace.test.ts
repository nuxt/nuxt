import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { Suspense, createApp, createSSRApp, createStaticVNode, h, nextTick, render, shallowReactive } from 'vue'

import NuxtIsland from '../../packages/nuxt/src/islands-v2/runtime/nuxt-island'
import { staticTreeOf } from '../../packages/nuxt/src/islands-v2/runtime/vnode/static-island'
import { getIslandHash, serializeIslandProps } from '../../packages/nuxt/src/app/island-hash'

// Only production Vue skips patching one static vnode with another.
// This build bundles its own renderer, so `NODE_ENV` cannot bring the development one back.
vi.mock('vue', () => import('vue/dist/vue.runtime.esm-browser.prod.js'))

const NONCE = 'aaaaaaaaaaaaaaaaaaaaaaaa'

let nuxtApp: ReturnType<typeof useNuxtApp>
let mounted: ReturnType<typeof createApp> | undefined
let errors: unknown[]
let keys: string[]

// The third step answers with empty HTML, the fourth with a fragment root.
const html = (step: number) => step === 3 ? '' : step === 4 ? '<!--[--><input value="initial"><p>help</p><!--]-->' : `<article><p>step ${step}</p></article>`
const wait = async (ms: number) => {
  await new Promise(resolve => setTimeout(resolve, ms))
  await nextTick()
}

function keyOf (step: number) {
  const key = `Foo_${getIslandHash({ name: 'Foo', props: serializeIslandProps({ step }), context: {}, source: undefined })}`
  keys.push(key)
  return key
}

async function mount (serverHtml?: string) {
  // A new `props` object on every render, as a page passing them inline does.
  const state = shallowReactive({ step: 1, renders: 0, shown: true })
  const container = document.createElement('div')
  container.innerHTML = serverHtml === undefined ? '' : `<main>${serverHtml}</main>`
  const app = (serverHtml === undefined ? createApp : createSSRApp)({
    render: () => h('main', [state.shown
      ? h(Suspense, null, { default: () => h(NuxtIsland, { 'name': 'Foo', 'props': { step: state.step }, 'data-renders': state.renders }) })
      : h('p', 'about')]),
  })
  Object.assign(app._context.provides, nuxtApp.vueApp._context.provides)
  Object.assign(app, { $nuxt: nuxtApp })
  app.config.errorHandler = (error) => { errors.push(error) }
  mounted = app
  app.mount(container)
  await wait(10)
  return { container, state }
}

describe('islands v2 static HTML in production', () => {
  beforeEach(() => {
    nuxtApp = useNuxtApp()
    errors = []
    keys = []
    vi.stubGlobal('fetch', vi.fn((url: string) => {
      const step = [1, 2, 3, 4].find(step => url.includes(keyOf(step)))!
      return Promise.resolve(Response.json({ html: html(step), nonce: NONCE }))
    }))
  })

  afterEach(() => {
    mounted?.unmount()
    mounted = undefined
    vi.unstubAllGlobals()
    nuxtApp.payload.serverRendered = false
    delete nuxtApp.payload.islandNonces
    for (const key of keys) { delete nuxtApp.payload.data[key] }
  })

  // The other tests prove nothing if Vue starts patching static vnodes, or the mock stops applying.
  it('runs against a Vue build that does not patch static vnodes', () => {
    const container = document.createElement('div')
    render(createStaticVNode('<p>old</p>', 1), container)
    render(createStaticVNode('<p>new</p>', 1), container)
    expect(container.innerHTML).toBe('<p>old</p>')
  })

  it('keeps the DOM when equal props are applied again, and removes it on unmount', async () => {
    const { container, state } = await mount()
    const article = container.querySelector('article')
    expect(article).not.toBeNull()

    state.renders++
    await wait(150)
    expect(container.querySelector('article')).toBe(article)

    state.shown = false
    await wait(10)
    expect(errors).toEqual([])
    expect(container.innerHTML).toBe('<main><p>about</p></main>')
  })

  it('keeps a fetched fragment root when equal props are applied again', async () => {
    const { container, state } = await mount()
    state.step = 4
    await wait(150)
    const input = container.querySelector('input')
    expect(input).not.toBeNull()

    state.renders++
    await wait(150)
    expect(container.querySelector('input')).toBe(input)

    state.shown = false
    await wait(10)
    expect(errors).toEqual([])
    expect(container.innerHTML).toBe('<main><p>about</p></main>')
  })

  it('replaces the DOM when the props change, then removes it on unmount', async () => {
    const { container, state } = await mount()

    for (const step of [2, 1]) {
      state.step = step
      await wait(150)
      expect(container.innerHTML).toBe(`<main>${html(step)}</main>`)
      // A render with equal props applies the cached response again.
      state.renders++
      await wait(150)
      expect(container.innerHTML).toBe(`<main>${html(step)}</main>`)
    }

    state.shown = false
    await wait(10)
    expect(errors).toEqual([])
    expect(container.innerHTML).toBe('<main><p>about</p></main>')
  })

  it.each([
    ['an element root', html(1)],
    ['a fragment root', `<!--[-->${html(1)}<p>second</p><!--]-->`],
  ])('replaces hydrated HTML with %s when the props change, then removes it on unmount', async (_, serverHtml) => {
    nuxtApp.payload.serverRendered = true
    nuxtApp.payload.islandNonces = { [keyOf(1)]: 0 }
    const { container, state } = await mount(serverHtml)
    expect(container.innerHTML).toBe(`<main>${serverHtml}</main>`)
    expect(fetch).not.toHaveBeenCalled()

    state.step = 2
    await wait(150)
    expect(container.innerHTML).toBe(`<main>${html(2)}</main>`)

    state.shown = false
    await wait(10)
    expect(errors).toEqual([])
    expect(container.innerHTML).toBe('<main><p>about</p></main>')
  })

  it('keeps hydrated DOM when equal props are applied again', async () => {
    nuxtApp.payload.serverRendered = true
    nuxtApp.payload.islandNonces = { [keyOf(1)]: 0 }
    const { container, state } = await mount(html(1))
    const article = container.querySelector('article')

    state.renders++
    await wait(150)
    expect(container.querySelector('article')).toBe(article)

    state.shown = false
    await wait(10)
    expect(errors).toEqual([])
    expect(container.innerHTML).toBe('<main><p>about</p></main>')
  })

  it('renders empty HTML without touching the nodes around it', async () => {
    const container = document.createElement('div')
    const state = shallowReactive({ html: html(1) })
    let tree: ReturnType<typeof staticTreeOf> | undefined
    const app = createApp({
      render: () => h('main', [h('header'), tree = staticTreeOf(state.html, tree), h('footer')]),
    })
    app.config.errorHandler = (error) => { errors.push(error) }
    mounted = app
    app.mount(container)

    for (const next of ['', html(2), '', '']) {
      state.html = next
      await nextTick()
      expect(container.innerHTML).toBe(`<main><header></header>${next || '<!---->'}<footer></footer></main>`)
    }
    expect(errors).toEqual([])
  })

  it('shows nothing for a response with empty HTML, then removes it on unmount', async () => {
    const { container, state } = await mount()

    for (const step of [3, 1]) {
      state.step = step
      await wait(150)
      expect(container.innerHTML).toBe(`<main>${html(step) || '<!---->'}</main>`)
    }

    state.shown = false
    await wait(10)
    expect(errors).toEqual([])
    expect(container.innerHTML).toBe('<main><p>about</p></main>')
  })

  it('does not reuse a hydrated text root for the HTML of an element', () => {
    const container = document.createElement('div')
    container.innerHTML = '&lt;b&gt;x&lt;/b&gt;'
    const text = createStaticVNode('', 1)
    const app = createSSRApp({ render: () => text })
    mounted = app
    app.mount(container)
    expect(text.children).toBe('<b>x</b>')

    expect(staticTreeOf('<b>x</b>', text)).not.toBe(text)
  })
})
