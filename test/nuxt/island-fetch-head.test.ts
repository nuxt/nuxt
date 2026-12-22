import { afterEach, describe, expect, it, vi } from 'vitest'
import { createApp, defineComponent, h, nextTick, reactive, shallowReactive } from 'vue'
import { injectHead } from '@unhead/vue'

import { useIslandFetch } from '../../packages/nuxt/src/app/components/island-fetch'
import type { IslandFetchOptions } from '../../packages/nuxt/src/app/components/island-fetch'
import { readRemoteResponse } from '../../packages/nuxt/src/islands-v2/runtime/utils/remote'

vi.mock('#build/nuxt.config.mjs', async importOriginal => ({
  ...await importOriginal<Record<string, unknown>>(),
  remoteComponentIslands: true,
}))

let mounted: ReturnType<typeof createApp> | undefined

afterEach(() => {
  mounted?.unmount()
  mounted = undefined
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
})

function deferred<T> () {
  let resolve!: (value: T) => void
  const promise = new Promise<T>((r) => { resolve = r })
  return { promise, resolve }
}

// Mounts a component that fetches an island with `props`, and spies on the head entries it pushes.
function mountIsland (props: IslandFetchOptions['props'], apply: IslandFetchOptions['apply'] = () => {}) {
  const nuxtApp = useNuxtApp()
  const entries: { dispose: ReturnType<typeof vi.fn> }[] = []
  let fetchComponent!: () => Promise<void>
  const app = createApp(defineComponent({
    setup () {
      const head = injectHead()
      const push = head.push.bind(head)
      vi.spyOn(head, 'push').mockImplementation((...args: Parameters<typeof push>) => {
        const entry = push(...args)
        entries.push(entry as unknown as { dispose: ReturnType<typeof vi.fn> })
        vi.spyOn(entry, 'dispose')
        return entry
      })
      ;({ fetchComponent } = useIslandFetch({
        props,
        emit: () => {},
        toPayload: ({ html, ...data }) => ({ revive: data, data: { ...data, html } }),
        apply,
        readRemoteResponse,
      }))
      return () => h('div')
    },
  }))
  Object.assign(app._context.provides, nuxtApp.vueApp._context.provides)
  Object.assign(app, { $nuxt: nuxtApp })
  app.mount(document.createElement('div'))
  mounted = app
  return { app, entries, fetchComponent: () => fetchComponent() }
}

describe('island fetch head entries', () => {
  it('removes a whole remote head as soon as the grant is withdrawn, before the next fetch', async () => {
    vi.stubGlobal('fetch', vi.fn(() => Promise.resolve(Response.json({ html: '<div>x</div>', head: { script: [{ innerHTML: 'trusted()' }] } }))))
    const props = reactive<IslandFetchOptions['props']>({ name: 'Remote', source: 'https://remote.test', dangerouslyLoadClientComponents: true })
    const { entries, fetchComponent } = mountIsland(props)
    await fetchComponent()
    expect(entries).toHaveLength(1)

    props.dangerouslyLoadClientComponents = false
    await nextTick()
    expect(entries[0]!.dispose).toHaveBeenCalledTimes(1)
  })

  it('pushes no head for a response that settles after the island unmounts', async () => {
    const response = deferred<Response>()
    vi.stubGlobal('fetch', vi.fn(() => response.promise))
    const props = reactive<IslandFetchOptions['props']>({ name: 'Foo' })
    const { app, entries, fetchComponent } = mountIsland(props)
    const fetched = fetchComponent()
    app.unmount()
    mounted = undefined
    response.resolve(Response.json({ html: '<div>x</div>', head: { style: [{ textContent: 'a {}' }] } }))
    await fetched
    expect(entries).toHaveLength(0)
  })
})

describe('island fetch payload', () => {
  it('fetches again after a response that could not be applied', async () => {
    const fetch = vi.fn((_url: string) => Promise.resolve(Response.json({ html: '<div>x</div>' })))
    vi.stubGlobal('fetch', fetch)
    const apply = vi.fn(() => {}).mockImplementationOnce(() => { throw new Error('invalid') })
    const { fetchComponent } = mountIsland({ name: 'Rejected' }, apply)
    await fetchComponent()
    await fetchComponent()
    expect(fetch).toHaveBeenCalledTimes(2)
    await fetchComponent()
    expect(fetch).toHaveBeenCalledTimes(2)
    expect(apply).toHaveBeenCalledTimes(3)
  })

  it('keeps a response another instance stored when its own could not be applied', async () => {
    const responses = [deferred<Response>(), deferred<Response>()]
    const fetch = vi.fn((_url: string) => responses[fetch.mock.calls.length - 1]!.promise)
    vi.stubGlobal('fetch', fetch)
    const applying = deferred<void>()
    const failing = mountIsland({ name: 'Shared' }, async () => {
      await applying.promise
      throw new Error('invalid')
    })
    const failed = failing.fetchComponent()
    const other = mountIsland({ name: 'Shared' })
    const fetched = other.fetchComponent()
    responses[0]!.resolve(Response.json({ html: '<div>rejected</div>' }))
    await nextTick()
    responses[1]!.resolve(Response.json({ html: '<div>valid</div>' }))
    await fetched
    applying.resolve()
    await failed

    const remounted = vi.fn()
    await mountIsland({ name: 'Shared' }, remounted).fetchComponent()
    expect(fetch).toHaveBeenCalledTimes(2)
    expect(remounted).toHaveBeenCalledWith(expect.objectContaining({ html: '<div>valid</div>' }))
    failing.app.unmount()
    other.app.unmount()
  })

  it('stores the context the island was requested with', async () => {
    const response = deferred<Response>()
    const fetch = vi.fn((_url: string) => response.promise)
    vi.stubGlobal('fetch', fetch)
    const { payload } = useNuxtApp()
    const existing = Object.keys(payload.data)
    const context = { mode: 'requested' }
    const { fetchComponent } = mountIsland(shallowReactive({ name: 'Contextual', context }))
    const fetched = fetchComponent()
    context.mode = 'changed'
    response.resolve(Response.json({ html: '<div>x</div>' }))
    await fetched

    expect(fetch.mock.calls[0]![0]).toContain('mode=requested')
    const [key] = Object.keys(payload.data).filter(key => !existing.includes(key))
    expect(payload.data[key!].__nuxt_island.params).toEqual({ mode: 'requested' })
    delete payload.data[key!]
  })
})
