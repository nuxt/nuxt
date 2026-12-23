import { afterEach, describe, expect, it, vi } from 'vitest'
import { Suspense, createSSRApp, h, nextTick, reactive } from 'vue'

import NuxtIsland from '../../packages/nuxt/src/islands-v2/runtime/nuxt-island'

const { gate } = vi.hoisted(() => {
  let open!: () => void
  const promise = new Promise<void>((resolve) => { open = resolve })
  return { gate: { promise, open } }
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

describe('islands v2 inert hydration', () => {
  it('does not keep the server HTML of props the island changed while its client runtime loaded', async () => {
    const nuxtApp = useNuxtApp()
    nuxtApp.payload.serverRendered = true
    vi.stubGlobal('fetch', vi.fn().mockRejectedValue(new Error('offline')))
    const container = document.createElement('div')
    container.innerHTML = '<main><div><p>stale</p></div></main>'
    document.body.append(container)
    const props = reactive<Record<string, unknown>>({ name: 'Foo', onError: () => {} })
    const app = createSSRApp({ render: () => h('main', [h(Suspense, null, { default: () => h(NuxtIsland, props) })]) })
    Object.assign(app._context.provides, nuxtApp.vueApp._context.provides)
    Object.assign(app, { $nuxt: nuxtApp })
    app.config.warnHandler = () => {}
    mounted = app
    app.mount(container)
    await wait(10)

    props.props = { other: true }
    gate.open()
    await wait(200)
    expect(container.innerHTML).not.toContain('stale')
  })
})
