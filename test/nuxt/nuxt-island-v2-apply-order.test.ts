import { afterEach, describe, expect, it, vi } from 'vitest'
import { Suspense, createApp, defineComponent, h, nextTick, reactive } from 'vue'

import NuxtIsland from '../../packages/nuxt/src/islands-v2/runtime/nuxt-island'
import { encodeMarker } from '../../packages/nuxt/src/islands-v2/runtime/utils/markers'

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

vi.mock('../../packages/nuxt/src/islands-v2/runtime/loader', () => ({
  default: defineComponent({ props: ['data'], setup: () => () => h('span', 'client') }),
}))

const NONCE = 'aaaaaaaaaaaaaaaaaaaaaaaa'

let mounted: ReturnType<typeof createApp> | undefined

afterEach(() => {
  mounted?.unmount()
  mounted = undefined
  vi.unstubAllGlobals()
})

async function wait (ms: number) {
  await new Promise(resolve => setTimeout(resolve, ms))
  await nextTick()
}

describe('islands v2 response application', () => {
  it('does not show a response whose props changed while it waited for the client runtime', async () => {
    const island = (text: string) => `<div><p>${text}</p><!--i:c:${NONCE}${encodeMarker([null, '/a.vue', 'default'])}--><span>c</span><!--/i:c:${NONCE}--></div>`
    const fetch = vi.fn()
      .mockResolvedValueOnce(Response.json({ html: island('stale'), nonce: NONCE }))
      .mockResolvedValue(Response.json({ html: island('fresh'), nonce: NONCE }))
    vi.stubGlobal('fetch', fetch)
    const props = reactive({ name: 'Foo', props: { step: 1 } })
    const nuxtApp = useNuxtApp()
    const container = document.createElement('div')
    const app = createApp({ render: () => h('main', [h(Suspense, null, { default: () => h(NuxtIsland, props) })]) })
    Object.assign(app._context.provides, nuxtApp.vueApp._context.provides)
    Object.assign(app, { $nuxt: nuxtApp })
    mounted = app
    app.mount(container)
    await wait(10)
    expect(fetch).toHaveBeenCalledTimes(1)

    props.props = { step: 2 }
    gate.open()
    // Within the 100ms before the island fetches the new props.
    await wait(50)
    expect(container.innerHTML).not.toContain('stale')

    await wait(200)
    expect(container.innerHTML).toContain('fresh')
  })
})
