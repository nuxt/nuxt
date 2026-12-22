import { afterEach, describe, expect, it, vi } from 'vitest'
import { Suspense, createSSRApp, h, nextTick, reactive } from 'vue'

import NuxtIsland from '../../packages/nuxt/src/islands-v2/runtime/nuxt-island'
import { getIslandHash } from '../../packages/nuxt/src/app/island-hash'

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
  return { default: defineComponent({ props: ['data'], setup: () => () => h('span', 'client') }) }
})

let mounted: ReturnType<typeof createSSRApp> | undefined

afterEach(() => {
  mounted?.unmount()
  mounted = undefined
  vi.unstubAllGlobals()
  const { payload } = useNuxtApp()
  payload.serverRendered = false
  payload.islandNonces = undefined
  document.body.innerHTML = ''
})

async function wait (ms: number) {
  await new Promise(resolve => setTimeout(resolve, ms))
  await nextTick()
}

describe('islands v2 hydration with props changed while the client runtime loads', () => {
  it('fetches the island for its new props', async () => {
    const nuxtApp = useNuxtApp()
    nuxtApp.payload.serverRendered = true
    const key = `Foo_${getIslandHash({ name: 'Foo', props: {} })}`
    nuxtApp.payload.islandNonces = { [key]: 0 }
    vi.stubGlobal('fetch', vi.fn(() => Promise.resolve(Response.json({ html: '<div><p>fresh</p></div>', nonce: 'ffffffffffffffffffffffff' }))))
    const container = document.createElement('div')
    container.innerHTML = '<main><!--[--><p>stale</p><!--note--><!--]--></main>'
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
    await wait(10)
    gate.open()
    await vi.waitFor(() => expect(container.innerHTML).toContain('fresh'))
    expect(container.innerHTML).not.toContain('stale')
    expect(nuxtApp.payload.data[key]?.html).toContain('stale')
  })
})
