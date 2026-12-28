import { afterEach, describe, expect, it, vi } from 'vitest'
import { Suspense, createSSRApp, h, nextTick, reactive } from 'vue'

import NuxtIsland from '../../packages/nuxt/src/islands-v2/runtime/nuxt-island'
import { encodeMarker } from '../../packages/nuxt/src/islands-v2/runtime/utils/markers'

const { gate } = vi.hoisted(() => {
  let open!: () => void
  const promise = new Promise<void>((resolve) => { open = resolve })
  return { gate: { promise, open } }
})

vi.mock('../../packages/nuxt/src/islands-v2/runtime/vnode/client', async (importOriginal) => {
  await gate.promise
  return importOriginal()
})

vi.mock('../../packages/nuxt/src/islands-v2/runtime/loader', async () => {
  const { defineComponent, h } = await import('vue')
  return { default: defineComponent({ inheritAttrs: false, setup: () => () => h('span', 'client') }) }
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

describe('islands v2 hydration with a response waiting for the client runtime', () => {
  it('shows the response once hydrated, without a mismatch', async () => {
    const nonce = 'ffffffffffffffffffffffff'
    const nuxtApp = useNuxtApp()
    nuxtApp.payload.serverRendered = true
    const html = `<div><p>fresh</p><!--i:c:${nonce}${encodeMarker([null, '/a.vue', 'default'])}--><span>client</span><!--/i:c:${nonce}--></div>`
    vi.stubGlobal('fetch', vi.fn(() => Promise.resolve(Response.json({ html, nonce }))))
    const consoleError = vi.spyOn(console, 'error')
    const container = document.createElement('div')
    container.innerHTML = '<main><div><p>stale</p></div></main>'
    document.body.append(container)
    const props = reactive<Record<string, unknown>>({ name: 'Foo' })
    const app = createSSRApp({ render: () => h('main', [h(Suspense, null, { default: () => h(NuxtIsland, props) })]) })
    Object.assign(app._context.provides, nuxtApp.vueApp._context.provides)
    Object.assign(app, { $nuxt: nuxtApp })
    app.config.warnHandler = () => {}
    mounted = app
    app.mount(container)
    await wait(10)

    props.props = { other: true }
    await vi.waitFor(() => expect(fetch).toHaveBeenCalled())
    await wait(10)
    gate.open()
    await vi.waitFor(() => expect(container.innerHTML).toBe(`<main>${html}</main>`))
    expect(consoleError).not.toHaveBeenCalled()
  })
})
