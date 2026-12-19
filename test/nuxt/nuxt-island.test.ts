import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { defineComponent, h, nextTick, popScopeId, pushScopeId } from 'vue'
import { serve } from 'srvx/node'
import type { ServerHandler } from 'srvx'
import { mountSuspended } from '@nuxt/test-utils/runtime'
import { getPort } from 'get-port-please'
import { $fetch } from '#build/fetch'

import { createServerComponent } from '../../packages/nuxt/src/components/runtime/server-component'
import NuxtIsland from '../../packages/nuxt/src/app/components/nuxt-island'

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
    selectiveClient: true,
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

const consoleError = vi.spyOn(console, 'error')
const consoleWarn = vi.spyOn(console, 'warn')

function expectNoConsoleIssue () {
  expect(consoleError).not.toHaveBeenCalled()
  expect(consoleWarn).not.toHaveBeenCalled()
}

function islandResponse (data: unknown) {
  return {
    ok: true,
    status: 200,
    statusText: 'OK',
    _data: data,
    headers: new Headers(),
  }
}

let fetchRawSpy: ReturnType<typeof vi.spyOn> | undefined

function stubFetchRaw (impl: (...args: any[]) => any) {
  fetchRawSpy = vi.spyOn($fetch, 'raw').mockImplementation(impl)
  return fetchRawSpy
}

afterEach(() => {
  fetchRawSpy?.mockRestore()
  fetchRawSpy = undefined
})

describe('runtime server component', () => {
  beforeEach(() => {
    consoleError.mockClear()
    consoleWarn.mockClear()
  })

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

  it.each([
    { name: 'valid', scopeId: 'data-v-deadbeef', expectedScopeId: 'data-v-deadbeef-s' },
    { name: 'invalid', scopeId: 'x onmouseover=alert(1)', expectedScopeId: undefined },
    { name: 'trailing-newline', scopeId: 'data-v-deadbeef\n', expectedScopeId: undefined },
  ])('should validate the scope ID of a remote island slot ($name)', async ({ name, scopeId, expectedScopeId }) => {
    stubFetchRaw(() => Promise.resolve(islandResponse({
      id: '123',
      html: '<div data-island-uid><div data-island-uid data-island-slot="default"></div></div>',
      state: {},
      head: { link: [], style: [] },
      slots: {
        default: {
          props: [],
          scopeId,
        },
      },
    })))

    const wrapper = await mountSuspended(NuxtIsland, {
      props: {
        name: `RemoteSlot${name}`,
      },
      slots: {
        default: () => h('span', { id: `remote-slot-${name}` }, 'slot'),
      },
      attachTo: 'body',
    })

    try {
      const attributes = wrapper.find(`#remote-slot-${name}`).attributes()
      expect(Object.keys(attributes).find(attribute => attribute.endsWith('-s'))).toBe(expectedScopeId)
      expect(wrapper.html()).not.toContain('onmouseover')
      expect(wrapper.html()).not.toContain('alert(1)')
    } finally {
      wrapper.unmount()
    }
  })

  it('should not rewrite `data-island-uid` inside escaped island content', async () => {
    stubFetchRaw(() => Promise.resolve(islandResponse({
      id: '123',
      html: '<div data-island-uid><img alt="hello data-island-uid onerror=alert(1) x"><p>data-island-uid</p></div>',
      state: {},
      head: { link: [], style: [] },
    })))

    const wrapper = await mountSuspended(NuxtIsland, {
      props: {
        name: 'EscapedMarker',
      },
    })

    const img = wrapper.find('img')
    expect(img.attributes('alt')).toBe('hello data-island-uid onerror=alert(1) x')
    expect(img.attributes()).not.toHaveProperty('onerror')
    expect(wrapper.find('p').text()).toBe('data-island-uid')
    expect(wrapper.find('div').attributes('data-island-uid')).toBeTruthy()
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

describe('client components', () => {
  it('expect swapping nuxt-client should not trigger errors #25289', async () => {
    const mockPath = '/nuxt-client.js'
    const componentId = 'Client-12345'

    vi.doMock(mockPath, () => ({
      default: {
        name: 'ClientComponent',
        setup () {
          return () => h('div', 'client component')
        },
      },
    }))

    const fetchRaw = stubFetchRaw(() => {
      return Promise.resolve(islandResponse({
        id: '123',
        html: `<div data-island-uid>hello<div data-island-uid data-island-component="${componentId}"></div></div>`,
        state: {},
        head: {
          link: [],
          style: [],
        },
        components: {
          [componentId]: {
            html: '<div>fallback</div>',
            props: {},
            chunk: mockPath,
          },
        },
      }))
    })

    const wrapper = await mountSuspended(NuxtIsland, {
      props: {
        name: 'NuxtClient',
        props: {
          force: true,
        },
      },
      attachTo: 'body',
    })

    expect(fetchRaw).toHaveBeenCalledOnce()
    expect(removeDataIslandUid(wrapper.html())).toMatchInlineSnapshot(`
      "<div>hello<div data-island-component="Client-12345">
          <div>client component</div>
        </div>
      </div>
      <!--teleport start-->
      <!--teleport end-->"
    `)

    fetchRaw.mockImplementation(() => Promise.resolve(islandResponse({
      id: '123',
      html: '<div data-island-uid>hello<div><div>fallback</div></div></div>',
      state: {},
      head: {
        link: [],
        style: [],
      },
      components: {},
    })))

    await wrapper.vm.$.exposed!.refresh()
    await nextTick()
    expect(removeDataIslandUid(wrapper.html())).toMatchInlineSnapshot(`
        "<div>hello<div>
            <div>fallback</div>
          </div>
        </div>"
      `)

    fetchRaw.mockReset()
    expectNoConsoleIssue()
  })

  it('should not replace nested client components data-island-uid', async () => {
    const componentId = 'Client-12345'

    const fetchRaw = stubFetchRaw(() => {
      return Promise.resolve(islandResponse({
        id: '1234',
        html: `<div data-island-uid>hello<div data-island-uid="not-to-be-replaced" data-island-component="${componentId}"></div></div>`,
        state: {},
        head: {
          link: [],
          style: [],
        },
      }))
    })

    const wrapper = await mountSuspended(NuxtIsland, {
      props: {
        name: 'WithNestedClient',
        props: {
          force: true,
        },
      },
      attachTo: 'body',
    })

    expect(fetchRaw).toHaveBeenCalledOnce()
    expect(wrapper.html()).toContain('data-island-uid="not-to-be-replaced"')
    fetchRaw.mockReset()
    expectNoConsoleIssue()
  })

  it('pass a slot to a client components within islands', async () => {
    const mockPath = '/nuxt-client-with-slot.js'
    const componentId = 'ClientWithSlot-12345'

    vi.doMock(mockPath, () => ({
      default: defineComponent({
        name: 'ClientWithSlot',
        setup (_, { slots }) {
          return () => h('div', { class: 'client-component' }, slots.default?.())
        },
      }),
    }))

    const fetchRaw = stubFetchRaw(() => {
      return Promise.resolve(islandResponse({
        id: '123',
        html: `<div data-island-uid>hello<div data-island-uid data-island-component="${componentId}"></div></div>`,
        state: {},
        head: {
          link: [],
          style: [],
        },
        components: {
          [componentId]: {
            html: '<div>fallback</div>',
            props: {},
            chunk: mockPath,
            slots: {
              default: '<div>slot in client component</div>',
            },
          },
        },
      }))
    })

    const wrapper = await mountSuspended(NuxtIsland, {
      props: {
        name: 'NuxtClientWithSlot',
      },
      attachTo: 'body',
    })
    expect(fetchRaw).toHaveBeenCalledOnce()
    expect(removeDataIslandUid(wrapper.html())).toMatchInlineSnapshot(`
      "<div>hello<div data-island-component="ClientWithSlot-12345">
          <div class="client-component">
            <div style="display: contents" data-island-slot="default">
              <div>slot in client component</div>
            </div>
          </div>
        </div>
      </div>
      <!--teleport start-->
      <!--teleport end-->"
    `)

    expectNoConsoleIssue()
  })

  it('renders the right client component when ids collide across islands', async () => {
    const componentId = 'v-0-0-0'
    for (const name of ['a', 'b']) {
      vi.doMock(`/colliding-${name}.js`, () => ({
        default: defineComponent({
          setup () {
            return () => h('div', `client component ${name}`)
          },
        }),
      }))
    }

    stubFetchRaw((url: string) => {
      const name = url.includes('CollidingA') ? 'a' : 'b'
      return Promise.resolve(islandResponse({
        id: name,
        html: `<div data-island-uid>island ${name}<div data-island-uid data-island-component="${componentId}"></div></div>`,
        state: {},
        head: { link: [], style: [] },
        components: {
          [componentId]: { html: '<div>fallback</div>', props: {}, chunk: `/colliding-${name}.js` },
        },
      }))
    })

    const first = await mountSuspended(NuxtIsland, { props: { name: 'CollidingA' }, attachTo: 'body' })
    const second = await mountSuspended(NuxtIsland, { props: { name: 'CollidingB' }, attachTo: 'body' })

    expect(first.html()).toContain('client component a')
    expect(second.html()).toContain('client component b')
    expect(second.html()).not.toContain('client component a')
    expectNoConsoleIssue()
  })
})

function removeDataIslandUid (html: string) {
  return html.replaceAll(/ data-island-uid="[^"]*"/g, '')
}
