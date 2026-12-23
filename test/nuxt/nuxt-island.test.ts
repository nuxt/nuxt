import { afterEach, describe, expect, it, vi } from 'vitest'
import { defineComponent, h, nextTick, popScopeId, pushScopeId } from 'vue'
import { serve } from 'srvx/node'
import type { ServerHandler } from 'srvx'
import { mountSuspended } from '@nuxt/test-utils/runtime'
import { getPort } from 'get-port-please'

import { createServerComponent } from '../../packages/nuxt/src/components/runtime/server-component'
import NuxtIsland from '../../packages/nuxt/src/islands-v2/runtime/nuxt-island'

async function createServer (handler: ServerHandler) {
  const port = await getPort({ host: 'localhost', public: false, random: true })
  const server = serve({
    port,
    fetch: handler,
  })

  await server.ready()

  return {
    server,
    port,
  }
}

vi.mock('#build/nuxt.config.mjs', () => {
  return {
    // app config defaults
    appBaseURL: '/',
    appBuildAssetsDir: '/_nuxt/',
    appCdnURL: '',
    appHead: {},
    appId: 'nuxt-app',
    appKeepalive: false,
    appLayoutTransition: false,
    appPageTransition: false,
    appRootAttrs: { id: '__nuxt' },
    appRootTag: 'div',
    appSpaLoaderAttrs: {},
    appSpaLoaderTag: 'div',
    appSpaLoadingTemplate: false,
    appTeleportAttrs: { id: 'teleports' },
    appTeleportTag: 'div',
    appViewTransition: false,
    componentIslands: true,
    payloadExtraction: false,
    cookieStore: false,
    appManifest: false,
    serverPathFallback: false,
    staticRoutes: false,
    remoteComponentIslands: true,
    devPagesDir: null,
    devRootDir: null,
    devLogs: false,
    nuxtLinkDefaults: { componentName: 'NuxtLink' },
    asyncDataDefaults: {},
    fetchDefaults: {},
    vueAppRootContainer: '#__nuxt',
    viewTransition: false,
    outdatedBuildInterval: 3600000,
    multiApp: false,
    chunkErrorEvent: false,
    crawlLinks: false,
    spaLoadingTemplateOutside: false,
    purgeCachedData: false,
    granularCachedData: false,
    pendingWhenIdle: false,
    alwaysRunFetchOnKeyChange: false,
    asyncCallHook: false,
    clientNodePlaceholder: true,
    hasPluginDependencies: true,
    hasParallelPlugins: true,
    hasPluginHooks: true,
    hasIslandOptOutPlugins: true,
  }
})

const TEST_NONCE = 'testnonce12345678'

function islandResponse (data: Record<string, unknown>) {
  return Response.json({ nonce: TEST_NONCE, ...data })
}

let fetchRawSpy: ReturnType<typeof vi.fn> | undefined

function stubFetchRaw (impl: (...args: any[]) => any) {
  fetchRawSpy = vi.fn(impl)
  vi.stubGlobal('fetch', fetchRawSpy)
  return fetchRawSpy
}

afterEach(() => {
  vi.unstubAllGlobals()
  fetchRawSpy = undefined
})

describe('runtime server component', () => {
  it('expect no data-v- attributes #23051', () => {
    // @ts-expect-error test setup
    const vnode = createServerComponent('DummyName').setup!({
      lazy: false,
    }, {
      attrs: {
        'data-v-123': '',
        'test': 1,
      },
      slots: {},
      emit: vi.fn(),
      expose: vi.fn(),
    })()

    expect(vnode).toBeTruthy()
    expect(vnode.props?.props).toBeTypeOf('object')
    expect(vnode.props?.props).toMatchInlineSnapshot(`
      {
        "data-v-123": "",
        "test": 1,
      }
    `)
  })

  it('expect remote island to be rendered', async () => {
    const handler = () => new Response(JSON.stringify({
      html: '<div>hello world from another server</div>',
      state: {},
      head: { link: [], style: [] },
    }), { headers: { 'Content-Type': 'application/json' } })
    const { server, port } = await createServer(handler)
    const wrapper = await mountSuspended(NuxtIsland, {
      props: {
        name: 'Test',
        source: `http://localhost:${port}`,
      },
    })
    expect(wrapper.html()).toMatchInlineSnapshot('"<div>hello world from another server</div>"')
    await server.close()
  })

  it('expect remote island with baseURL to be rendered', async () => {
    let url: string
    const handler = (r: Request) => {
      url = r.url
      return new Response(JSON.stringify({
        html: '<div>hello world from another server</div>',
        state: {},
        head: { link: [], style: [] },
      }), { headers: { 'Content-Type': 'application/json' } })
    }
    const { server, port } = await createServer(handler)
    const wrapper = await mountSuspended(NuxtIsland, {
      props: {
        name: 'Test',
        source: `http://localhost:${port}/app`,
      },
    })
    expect(wrapper.html()).toMatchInlineSnapshot('"<div>hello world from another server</div>"')
    expect(url!.startsWith(`http://localhost:${port}/app/__nuxt_island`)).toBe(true)
    await server.close()
  })
  it('force refresh', async () => {
    let count = 0
    const fetchRaw = stubFetchRaw(() => {
      count++
      return Promise.resolve(islandResponse({
        id: '123',
        html: `<div>${count}</div>`,
        state: {},
        head: {
          link: [],
          style: [],
        },
      }))
    })

    const component = await mountSuspended(createServerComponent('dummyName'))
    expect(fetchRaw).toHaveBeenCalledOnce()

    expect(component.html()).toBe('<div>1</div>')

    await component.vm.$.exposed!.refresh()
    expect(fetchRaw).toHaveBeenCalledTimes(2)
    await nextTick()
    expect(component.html()).toBe('<div>2</div>')
    fetchRaw.mockReset()
  })

  it('expect NuxtIsland to emit an error', async () => {
    const fetchRaw = stubFetchRaw(() => {
      throw new Error('fetch error')
    })

    const wrapper = await mountSuspended(createServerComponent('ErrorServerComponent'), {
      props: {
        name: 'Error',
        props: {
          force: true,
        },
      },
      attachTo: 'body',
    })

    expect(fetchRaw).toHaveBeenCalledOnce()
    expect(wrapper.emitted('error')).toHaveLength(1)
    fetchRaw.mockReset()
  })

  it('expect NuxtIsland to have parent scopeId', async () => {
    stubFetchRaw(() => Promise.resolve(islandResponse({
      id: '123',
      html: '<div>hello</div>',
      state: {},
      head: { link: [], style: [] },
    })))

    const wrapper = await mountSuspended(defineComponent({
      render () {
        pushScopeId('data-v-654e2b21')
        const vnode = h(createServerComponent('dummyName'))
        popScopeId()
        return vnode
      },
    }))

    expect(wrapper.find('*').attributes()).toHaveProperty('data-v-654e2b21')
  })

  it('should ignore a scopeId that is not a Vue scope attribute', async () => {
    stubFetchRaw(() => Promise.resolve(islandResponse({
      id: '123',
      html: '<div>hello</div>',
      state: {},
      head: { link: [], style: [] },
    })))

    const wrapper = await mountSuspended(NuxtIsland, {
      props: {
        name: 'dummyName',
        scopeId: `x><img src=x onerror="globalThis.__xss=1"><x`,
      },
    })

    expect(wrapper.html()).not.toContain('onerror')
    expect(wrapper.html()).not.toContain('<img')
  })
})
