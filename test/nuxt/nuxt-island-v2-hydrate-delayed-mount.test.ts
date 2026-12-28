import { afterEach, describe, expect, it, vi } from 'vitest'
import { Suspense, createSSRApp, defineComponent, h, nextTick, reactive } from 'vue'

import NuxtIsland from '../../packages/nuxt/src/islands-v2/runtime/nuxt-island'

const { gate, sibling } = vi.hoisted(() => {
  const deferred = () => {
    let open!: () => void
    const promise = new Promise<void>((resolve) => { open = resolve })
    return { promise, open }
  }
  return { gate: deferred(), sibling: deferred() }
})

// The first import of the client runtime waits for the test.
vi.mock('../../packages/nuxt/src/islands-v2/runtime/vnode/client', async (importOriginal) => {
  await gate.promise
  return importOriginal()
})

vi.mock('../../packages/nuxt/src/islands-v2/runtime/loader', async () => {
  const { defineComponent, h } = await import('vue')
  return { default: defineComponent({ props: ['data'], setup: () => () => h('span', 'client') }) }
})

// Keeps the parent `<Suspense>` pending, which delays the island's `mounted` hook.
const Sibling = defineComponent({
  async setup () {
    await sibling.promise
    return () => h('aside', 'sibling')
  },
})

let mounted: ReturnType<typeof createSSRApp> | undefined

afterEach(() => {
  mounted?.unmount()
  mounted = undefined
  vi.unstubAllGlobals()
  useNuxtApp().payload.serverRendered = false
  document.body.innerHTML = ''
})

async function wait (ms: number) {
  await new Promise(resolve => setTimeout(resolve, ms))
  await nextTick()
}

describe('islands v2 hydration with a delayed mount', () => {
  it('keeps the latest response when another one applies before the island mounts', async () => {
    const nuxtApp = useNuxtApp()
    nuxtApp.payload.serverRendered = true
    const respond = (text: string) => Promise.resolve(Response.json({ html: `<div><p>${text}</p></div>`, nonce: 'ffffffffffffffffffffffff' }))
    vi.stubGlobal('fetch', vi.fn().mockImplementationOnce(() => respond('first')).mockImplementation(() => respond('second')))
    const container = document.createElement('div')
    container.innerHTML = '<main><section><div><p>stale</p></div><aside>sibling</aside></section></main>'
    document.body.append(container)
    const props = reactive<Record<string, unknown>>({ name: 'Foo' })
    const app = createSSRApp({ render: () => h('main', [h(Suspense, null, { default: () => h('section', [h(NuxtIsland, props), h(Sibling)]) })]) })
    Object.assign(app._context.provides, nuxtApp.vueApp._context.provides)
    Object.assign(app, { $nuxt: nuxtApp })
    app.config.warnHandler = () => {}
    mounted = app
    app.mount(container)
    await wait(10)

    props.props = { step: 1 }
    await vi.waitFor(() => expect(fetch).toHaveBeenCalledTimes(1))
    await wait(10)
    gate.open()
    await wait(20)
    props.props = { step: 2 }
    await vi.waitFor(() => expect(fetch).toHaveBeenCalledTimes(2))
    await wait(10)
    sibling.open()
    await vi.waitFor(() => expect(container.innerHTML).toContain('second'))
  })
})
