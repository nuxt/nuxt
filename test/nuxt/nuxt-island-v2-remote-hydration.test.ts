import { afterEach, describe, expect, it, vi } from 'vitest'
import { Suspense, createSSRApp, h, nextTick, reactive } from 'vue'

import NuxtIsland from '../../packages/nuxt/src/islands-v2/runtime/nuxt-island'
import { encodeMarker } from '../../packages/nuxt/src/islands-v2/runtime/utils/markers'
import { getIslandHash, serializeIslandProps } from '../../packages/nuxt/src/app/island-hash'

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

vi.mock('#build/nuxt.config.mjs', async importOriginal => ({
  ...await importOriginal<Record<string, unknown>>(),
  remoteComponentIslands: true,
}))

const NONCE = 'aaaaaaaaaaaaaaaaaaaaaaaa'
const SOURCE = 'https://remote.test'
const KEY = `Foo_${getIslandHash({ name: 'Foo', props: serializeIslandProps(undefined), context: {}, source: SOURCE })}`

let mounted: ReturnType<typeof createSSRApp> | undefined

afterEach(() => {
  mounted?.unmount()
  mounted = undefined
  vi.unstubAllGlobals()
  const nuxtApp = useNuxtApp()
  nuxtApp.payload.serverRendered = false
  delete nuxtApp.payload.islandNonces
  delete nuxtApp.payload.data[KEY]
  document.body.innerHTML = ''
})

async function wait (ms: number) {
  await new Promise(resolve => setTimeout(resolve, ms))
  await nextTick()
}

describe('islands v2 remote hydration', () => {
  it('hydrates remote server HTML as remote even if the source changes while the client runtime loads', async () => {
    const nuxtApp = useNuxtApp()
    nuxtApp.payload.serverRendered = true
    nuxtApp.payload.islandNonces = { [KEY]: { nonce: NONCE } }
    nuxtApp.payload.data[KEY] = {}
    vi.stubGlobal('fetch', vi.fn(() => new Promise(() => {})))
    const teleport = `<!--i:t:${NONCE}${encodeMarker(['body', false, '<img class="teleported">'])}--><!--teleport start--><!--teleport end-->`
    const container = document.createElement('div')
    container.innerHTML = `<main><div><p>remote</p>${teleport}</div></main>`
    document.body.append(container)
    const props = reactive<{ name: string, source?: string }>({ name: 'Foo', source: SOURCE })
    const app = createSSRApp({ render: () => h('main', [h(Suspense, null, { default: () => h(NuxtIsland, props) })]) })
    Object.assign(app._context.provides, nuxtApp.vueApp._context.provides)
    Object.assign(app, { $nuxt: nuxtApp })
    app.config.warnHandler = () => {}
    mounted = app
    app.mount(container)
    await wait(10)

    props.source = undefined
    gate.open()
    await wait(50)
    expect(document.body.querySelector('.teleported')).toBeNull()
  })
})
