import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'

import type { IslandFetchOptions } from '../src/app/components/island-fetch.ts'

const { config, nuxtApp, raw, revivers, tasks } = vi.hoisted(() => ({
  config: { remoteComponentIslands: true },
  nuxtApp: { isHydrating: false, payload: { data: {} as Record<string, any> }, runWithContext: (fn: () => unknown) => fn() } as Record<string, any>,
  raw: vi.fn(),
  revivers: {} as Record<string, (data: any) => any>,
  tasks: [] as { run: (signal: AbortSignal) => unknown }[],
}))

vi.mock('#build/nuxt.config.mjs', () => ({ componentIslands: true, get remoteComponentIslands () { return config.remoteComponentIslands } }))
vi.mock('#build/fetch', () => ({ $fetch: { raw } }))
vi.mock('../src/app/nuxt', () => ({
  defineNuxtPlugin: (plugin: unknown) => plugin,
  useNuxtApp: () => nuxtApp,
  useRuntimeConfig: () => ({ app: { baseURL: '/' } }),
}))
vi.mock('../src/app/composables/payload', () => ({
  definePayloadReviver: (name: string, fn: (data: any) => any) => { revivers[name] = fn },
  getNuxtClientPayload: () => ({}),
}))
vi.mock('../src/app/internal/prefetch-scheduler', () => ({
  usePrefetchScheduler: () => ({ schedule: (task: { run: (signal: AbortSignal) => unknown }) => { tasks.push(task) } }),
}))
vi.mock('../src/app/composables/ssr', () => ({ prerenderRoutes: vi.fn(), useRequestFetch: () => ({ raw }) }))
vi.mock('../src/app/composables/head', () => ({ injectHead: () => ({ push: () => ({ patch: vi.fn(), dispose: vi.fn() }) }) }))
vi.mock('../src/app/composables/error', () => ({
  createError: (input: { status: number, statusText: string }) => Object.assign(new Error(input.statusText), input),
}))

const SHAPES: [string, Partial<IslandFetchOptions>][] = [
  ['legacy', {}],
  ['islands v2', { shareServerFetch: true, guardRemote: true }],
]

const KEY = 'Foo_abc'

describe('payload entry left by the payload reviver', () => {
  const options = SHAPES[1]![1]

  beforeEach(() => {
    nuxtApp.payload.data = {}
    delete nuxtApp._islandPromises
    raw.mockImplementation(() => Promise.resolve(respond('<div>fresh</div>')))
    // `useIslandFetch` runs outside a component here, so Vue warns about `onBeforeUnmount`.
    vi.spyOn(console, 'warn').mockImplementation(() => {})
  })

  afterEach(() => {
    vi.restoreAllMocks()
    vi.clearAllMocks()
  })

  it.each([
    ['that never settles', () => new Promise(() => {})],
    ['that resolved with HTML', () => Promise.resolve({ html: '<div>prefetched</div>' })],
  ])('fetches over a prefetch promise that is not in flight, %s', async (_, prefetch) => {
    const island = await createIsland(options)
    nuxtApp.payload.data[island.islandKey.value] = prefetch()
    const settled = await Promise.race([island.fetchComponent().then(() => true), new Promise(resolve => setTimeout(resolve, 200, false))])
    expect(settled).toBe(true)
    expect(raw).toHaveBeenCalledTimes(1)
    expect(island.apply).toHaveBeenCalledWith(expect.objectContaining({ html: '<div>fresh</div>' }))
    expect(nuxtApp.payload.data[island.islandKey.value]).toMatchObject({ html: '<div>fresh</div>' })
  })

  it('fetches instead of failing on a prefetch that rejected', async () => {
    const island = await createIsland(options)
    const rejected = Promise.reject(Object.assign(new Error('Bad Request'), { status: 400 }))
    rejected.catch(() => {})
    nuxtApp.payload.data[island.islandKey.value] = rejected
    await island.fetchComponent()
    expect(island.error()).toBeUndefined()
    expect(raw).toHaveBeenCalledTimes(1)
    expect(island.apply).toHaveBeenCalledWith(expect.objectContaining({ html: '<div>fresh</div>' }))
  })

  it('reuses an entry the prefetch already replaced with its response, but not one without HTML', async () => {
    const island = await createIsland(options)
    nuxtApp.payload.data[island.islandKey.value] = { html: '<div>prefetched</div>' }
    await island.fetchComponent()
    expect(raw).not.toHaveBeenCalled()
    expect(island.apply).toHaveBeenCalledWith({ html: '<div>prefetched</div>' })

    nuxtApp.payload.data = {}
    delete nuxtApp._islandPromises
    raw.mockClear()
    const revived = await createIsland(options)
    nuxtApp.payload.data[revived.islandKey.value] = { html: '' }
    await revived.fetchComponent()
    expect(raw).toHaveBeenCalledTimes(1)
  })
})

describe('island mounting around the payload reviver prefetch', () => {
  const options = SHAPES[1]![1]

  beforeAll(async () => {
    vi.stubGlobal('window', {})
    const { default: plugin } = await import('../src/app/plugins/revive-payload.client.ts')
    await (plugin as any).setup(nuxtApp)
    vi.unstubAllGlobals()
  })

  beforeEach(() => {
    nuxtApp.payload.data = {}
    delete nuxtApp._islandPromises
    tasks.length = 0
    raw.mockImplementation(() => Promise.resolve(respond('<div>fresh</div>')))
    vi.spyOn(console, 'warn').mockImplementation(() => {})
  })

  afterEach(() => {
    vi.restoreAllMocks()
    vi.clearAllMocks()
    vi.unstubAllGlobals()
  })

  it('fetches once when the island mounts while the prefetch is queued', async () => {
    const fetch = stubFetch(() => Promise.resolve(Response.json({ html: '<div>prefetched</div>' })))
    const island = await createIsland(options)
    const promise = revive(island.islandKey.value)
    await island.fetchComponent()
    tasks[0]!.run(new AbortController().signal)
    await promise
    expect(raw).toHaveBeenCalledTimes(1)
    expect(fetch).not.toHaveBeenCalled()
    expect(island.apply).toHaveBeenCalledWith(expect.objectContaining({ html: '<div>fresh</div>' }))
    expect(nuxtApp.payload.data[island.islandKey.value]).toMatchObject({ html: '<div>fresh</div>' })
  })

  it('reuses the prefetch when the island mounts while it is in flight', async () => {
    const fetch = stubFetch(() => Promise.resolve(Response.json({ html: '<div>prefetched</div>' })))
    const island = await createIsland(options)
    revive(island.islandKey.value)
    tasks[0]!.run(new AbortController().signal)
    await island.fetchComponent()
    expect(fetch).toHaveBeenCalledTimes(1)
    expect(raw).not.toHaveBeenCalled()
    expect(island.apply).toHaveBeenCalledWith({ html: '<div>prefetched</div>' })
    expect(nuxtApp.payload.data[island.islandKey.value]).toEqual({ html: '<div>prefetched</div>' })
  })

  it.each([
    ['rejects', () => Promise.resolve(new Response(null, { status: 500 })), () => {}],
    ['is aborted', (_url: string, init?: RequestInit) => new Promise<Response>((_resolve, reject) => {
      init!.signal!.addEventListener('abort', () => reject(init!.signal!.reason))
    }), (controller: AbortController) => controller.abort()],
  ])('fetches for itself when the prefetch in flight %s', async (_, impl, settle) => {
    const fetch = stubFetch(impl)
    const island = await createIsland(options)
    revive(island.islandKey.value)
    const controller = new AbortController()
    tasks[0]!.run(controller.signal)
    const fetching = island.fetchComponent()
    settle(controller)
    await fetching
    expect(fetch).toHaveBeenCalledTimes(1)
    expect(raw).toHaveBeenCalledTimes(1)
    expect(island.error()).toBeUndefined()
    expect(island.apply).toHaveBeenCalledWith(expect.objectContaining({ html: '<div>fresh</div>' }))
  })

  it('still fetches on a forced refresh while the prefetch is in flight', async () => {
    const fetch = stubFetch(() => Promise.resolve(Response.json({ html: '<div>prefetched</div>' })))
    const island = await createIsland(options)
    const promise = revive(island.islandKey.value)
    tasks[0]!.run(new AbortController().signal)
    await island.fetchComponent(true)
    await promise
    expect(fetch).toHaveBeenCalledTimes(1)
    expect(raw).toHaveBeenCalledTimes(1)
    expect(island.apply).toHaveBeenCalledWith(expect.objectContaining({ html: '<div>fresh</div>' }))
    expect(nuxtApp.payload.data[island.islandKey.value]).toMatchObject({ html: '<div>fresh</div>' })
  })
})

describe('payload entry of a remote island', () => {
  it.each(SHAPES)('marks the entry so the payload reviver does not ask this app for it, %s options', async (_, options) => {
    nuxtApp.payload.data = {}
    raw.mockImplementation(() => Promise.resolve(respond('x')))
    vi.spyOn(console, 'warn').mockImplementation(() => {})
    const remote = await createIsland(options, { source: 'https://remote.test' })
    await remote.fetchComponent()
    const local = await createIsland(options)
    await local.fetchComponent()
    expect(nuxtApp.payload.data[remote.islandKey.value].__nuxt_island).toMatchObject({ remote: true })
    expect(nuxtApp.payload.data[local.islandKey.value].__nuxt_island).not.toHaveProperty('remote')
    vi.restoreAllMocks()
  })

  it.each(SHAPES)('leaves the entry unmarked when remote islands are disabled, %s options', async (_, options) => {
    config.remoteComponentIslands = false
    try {
      nuxtApp.payload.data = {}
      raw.mockImplementation(() => Promise.resolve(respond('x')))
      vi.spyOn(console, 'warn').mockImplementation(() => {})
      const island = await createIsland(options, { source: 'https://remote.test' })
      await island.fetchComponent()
      expect(raw).toHaveBeenLastCalledWith(expect.stringMatching(/^\/__nuxt_island\/Foo_/), expect.anything())
      expect(nuxtApp.payload.data[island.islandKey.value].__nuxt_island).not.toHaveProperty('remote')
    } finally {
      config.remoteComponentIslands = true
      vi.restoreAllMocks()
    }
  })
})

describe('island payload reviver', () => {
  beforeAll(async () => {
    vi.stubGlobal('window', {})
    const { default: plugin } = await import('../src/app/plugins/revive-payload.client.ts')
    await (plugin as any).setup(nuxtApp)
    vi.unstubAllGlobals()
  })

  beforeEach(() => {
    nuxtApp.payload.data = {}
    tasks.length = 0
  })

  afterEach(() => {
    vi.unstubAllGlobals()
  })

  it('stores the prefetched response in place of its pending promise', async () => {
    const fetch = stubFetch(() => Promise.resolve(Response.json({ html: '<div>x</div>' })))
    const revived = revivers.Island!({ key: KEY, params: { a: '1' }, result: { head: {} } })
    expect(revived).toEqual({ html: '', head: {} })
    const promise = nuxtApp.payload.data[KEY]
    expect(promise).toBeInstanceOf(Promise)

    tasks[0]!.run(new AbortController().signal)
    await expect(promise).resolves.toEqual({ html: '<div>x</div>' })
    expect(fetch).toHaveBeenCalledWith(`/__nuxt_island/${KEY}.json?a=1`, expect.anything())
    expect(nuxtApp.payload.data[KEY]).toEqual({ html: '<div>x</div>' })
  })

  it.each([
    ['took the key over', undefined],
    ['stored its response', { html: '<div>new</div>' }],
  ])('does not fetch when the island %s before the prefetch ran', async (_, own) => {
    const fetch = stubFetch(() => Promise.resolve(Response.json({ html: '<div>old</div>' })))
    revivers.Island!({ key: KEY, result: {} })
    const promise = nuxtApp.payload.data[KEY]
    if (own) {
      nuxtApp.payload.data[KEY] = own
    } else {
      delete nuxtApp.payload.data[KEY]
    }

    tasks[0]!.run(new AbortController().signal)
    await expect(promise).resolves.toBe(own)
    expect(fetch).not.toHaveBeenCalled()
    expect(nuxtApp.payload.data[KEY]).toBe(own)
    expect(KEY in nuxtApp.payload.data).toBe(own !== undefined)
  })

  it('drops its promise when the prefetch fails, but not a response the island stored', async () => {
    stubFetch(() => Promise.resolve(new Response(null, { status: 500 })))
    revivers.Island!({ key: KEY, result: {} })
    tasks[0]!.run(new AbortController().signal)
    await expect(nuxtApp.payload.data[KEY]).rejects.toMatchObject({ status: 500 })
    expect(nuxtApp.payload.data).not.toHaveProperty(KEY)

    revivers.Island!({ key: KEY, result: {} })
    const promise = nuxtApp.payload.data[KEY]
    tasks[1]!.run(new AbortController().signal)
    const own = { html: '<div>new</div>' }
    nuxtApp.payload.data[KEY] = own
    await expect(promise).rejects.toMatchObject({ status: 500 })
    expect(nuxtApp.payload.data[KEY]).toBe(own)
  })

  it('never prefetches a remote island', () => {
    const fetch = stubFetch(() => Promise.resolve(Response.json({ html: 'x' })))
    expect(revivers.Island!({ key: KEY, remote: true, result: {} })).toEqual({ html: '' })
    expect(tasks).toHaveLength(0)
    expect(fetch).not.toHaveBeenCalled()
    expect(nuxtApp.payload.data).not.toHaveProperty(KEY)
  })
})

async function createIsland (options: Partial<IslandFetchOptions>, props: Record<string, unknown> = {}) {
  const { useIslandFetch } = await import('../src/app/components/island-fetch.ts')
  const apply = vi.fn()
  let error: unknown
  const island = useIslandFetch({
    props: { name: 'Foo', ...props },
    emit: (_, e) => { error = e },
    toPayload: ({ html, ...data }) => ({ revive: data, data: { ...data, html } }),
    apply,
    ...options,
  } satisfies IslandFetchOptions)
  return { ...island, apply, error: () => error }
}

function revive (key: string): Promise<unknown> {
  revivers.Island!({ key, result: {} })
  return nuxtApp.payload.data[key].catch(() => {})
}

function stubFetch (impl: (url: string, init?: RequestInit) => Promise<Response>) {
  const fetch = vi.fn(impl)
  vi.stubGlobal('fetch', fetch)
  return fetch
}

function respond (html: string) {
  return Object.assign(Response.json({ html }), { _data: { html } })
}
