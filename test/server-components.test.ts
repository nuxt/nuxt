import { connect } from 'node:net'
import { describe, expect, it } from 'vitest'
import { withQuery } from 'ufo'
import { normalize } from 'pathe'
import { isWindows } from 'std-env'
import { $fetch, fetch, url } from '@nuxt/test-utils/e2e'
import type { NuxtIslandResponse } from 'nuxt/app'
import { getIslandHash, serializeIslandProps } from '../packages/nuxt/src/app/island-hash'
import { MAX_VFOR_LENGTH } from '../packages/nuxt/src/app/components/vfor'
import { MAX_ISLAND_BODY_BYTES, MAX_ISLAND_DRAIN_BYTES } from '../packages/nitropack-server/src/runtime/utils/island-props'

import { inlineErrorRendering, isDev, isNitroV3, isWebpack, nitroMajor, runsOnceInMatrix as once, runsOncePerBuildInMatrix as oncePerBuild, runsOncePerViteBuilderInMatrix as oncePerServer } from './matrix'
import { fixturePath, renderPage, setupFixture } from './utils'

/** Projects asserting on error responses, including the inline error rendering variants. */
const errorProjects = oncePerServer || inlineErrorRendering

/** Per-step cap under the fixture projects' `testTimeout` (20s, 60s on Windows), so a stalled wait names the step that stalled. */
const STEP_TIMEOUT = isWindows ? 45_000 : 15_000

function islandURL (name: string, opts: { props?: Record<string, any>, context?: Record<string, any> } = {}) {
  const serializedProps = serializeIslandProps(opts.props)
  const ctx = opts.context ?? {}
  const hashId = getIslandHash({ name, props: serializedProps, context: ctx })
  const query: Record<string, any> = { ...ctx }
  if (opts.props) { query.props = serializedProps }
  return withQuery(`/__nuxt_island/${name}_${hashId}.json`, query)
}

await setupFixture('server-components', oncePerBuild || errorProjects, {
  browser: true,
  nuxtConfig: {
    hooks: {
      'modules:done' () {
        // TODO: investigate whether to upstream a fix to vite-plugin-vue or nuxt/test-utils
        // Vite reads its `isProduction` value from NODE_ENV and passes this to some plugins
        // like vite-plugin-vue
        if (!isDev) {
          process.env.NODE_ENV = 'production'
        }
      },
    },
  },
})

describe.skipIf(!oncePerBuild)('server components/islands', () => {
  it('/islands', async () => {
    const { page } = await renderPage('/islands')
    const islandRequest = page.waitForResponse(response => response.url().includes('/__nuxt_island/') && response.status() === 200)
    await page.locator('#increase-pure-component').click()
    await islandRequest

    await page.locator('#slot-in-server').getByText('Slot with in .server component').waitFor()
    await page.locator('#test-slot').getByText('Slot with name test').waitFor()

    // test fallback slot with v-for
    expect(await page.locator('.fallback-slot-content').all()).toHaveLength(2)
    // test islands update
    await page.locator('.box').getByText('"number": 101,').first().waitFor()
    const requests = [
      page.waitForResponse(response => response.url().includes('/__nuxt_island/LongAsyncComponent') && response.status() === 200),
      page.waitForResponse(response => response.url().includes('/__nuxt_island/AsyncServerComponent') && response.status() === 200),
    ]
    await page.locator('#update-server-components').click()
    await Promise.all(requests)

    await page.locator('#async-server-component-count').getByText('1').waitFor()
    await page.locator('#long-async-component-count').getByText('1').waitFor()

    // test islands slots interactivity
    await page.locator('#first-sugar-counter button').click()
    expect(await page.locator('#first-sugar-counter').innerHTML()).toContain('Sugar Counter 13')

    // test islands mounted client side with slot
    await page.locator('#show-island').click()
    expect(await page.locator('#island-mounted-client-side').innerHTML()).toContain('Interactive testing slot post SSR')
    expect(await page.locator('#island-mounted-client-side').innerHTML()).toContain('Sugar Counter')

    // test islands wrapped with client-only
    expect(await page.locator('#wrapped-client-only').innerHTML()).toContain('Was router enabled')

    if (!isWebpack) {
      // test nested client components
      await page.locator('.server-with-nested-client button').click()
      expect(await page.locator('.server-with-nested-client .sugar-counter').innerHTML()).toContain('Sugar Counter 13 x 1 = 13')
    }

    if (!isWebpack) {
      // test client component interactivity
      expect(await page.locator('.interactive-component-wrapper').innerHTML()).toContain('Sugar Counter 12')
      await page.locator('.interactive-component-wrapper button').click()
      expect(await page.locator('.interactive-component-wrapper').innerHTML()).toContain('Sugar Counter 13')
    }

    await page.close()
  })

  it('lazy server components', async () => {
    const { page, consoleLogs } = await renderPage('/server-components/lazy/start')

    await page.getByText('Go to page with lazy server component').click()

    const text = await page.innerText('pre')
    expect(text).toMatchInlineSnapshot('" End page <pre></pre><section id="fallback"> Loading server component </section><section id="no-fallback"><div></div></section><div></div>"')
    expect(text).not.toContain('async component that was very long')
    expect(text).toContain('Loading server component')

    await page.waitForFunction(() => (document.querySelector('#no-fallback') as HTMLElement)?.innerText?.includes('async component'))
    await page.waitForFunction(() => (document.querySelector('#fallback') as HTMLElement)?.innerText?.includes('async component'))

    await page.goBack({ waitUntil: 'networkidle' })
    await page.getByText('Go to page with lazy server component').click()
    await page.waitForLoadState('networkidle')

    expect(consoleLogs.filter(l => l.type === 'error')).toHaveLength(0)

    await page.close()
  })

  it('should not preload a component only used by a server component', async () => {
    const { page } = await renderPage('/islands')
    const links = await page.locator('link').all()
    for (const link of links) {
      if (await link.getAttribute('rel') === 'modulepreload') {
        expect(await link.getAttribute('href')).not.toContain('ComponentWithRef')
      }
    }

    await page.close()
  })

  it('non-lazy server components', async () => {
    const { page } = await renderPage('/server-components/lazy/start')
    await page.waitForLoadState('networkidle')
    await page.getByText('Go to page without lazy server component').click()

    const text = (await page.innerText('pre')).replaceAll(/ data-island-uid="[^"]*"/g, '').replace(/data-island-component="[^"]*"/g, 'data-island-component')

    if (isWebpack) {
      expect(text).toMatchInlineSnapshot('" End page <pre></pre><section id="fallback"><div> This is a .server (20ms) async component that was very long ... <div id="async-server-component-count">42</div><div class="sugar-counter"> Sugar Counter 12 x 1 = 12 <button> Inc </button></div><!--[--><div style="display: contents;" data-island-slot="default"><!--teleport start--><!--teleport end--></div><!--]--></div></section><section id="no-fallback"><div> This is a .server (20ms) async component that was very long ... <div id="async-server-component-count">42</div><div class="sugar-counter"> Sugar Counter 12 x 1 = 12 <button> Inc </button></div><!--[--><div style="display: contents;" data-island-slot="default"><!--teleport start--><!--teleport end--></div><!--]--></div></section><div> ServerWithClient.server.vue : <p>count: 0</p> This component should not be preloaded <div><!--[--><div>a</div><div>b</div><div>c</div><!--]--></div> This is not interactive <div class="sugar-counter"> Sugar Counter 12 x 1 = 12 <button> Inc </button></div><div class="interactive-component-wrapper" style="border:solid 1px red;"> The component below is not a slot but declared as interactive <div class="sugar-counter" nuxt-client=""> Sugar Counter 12 x 1 = 12 <button> Inc </button></div></div></div>"')
    } else {
      expect(text).toMatchInlineSnapshot('" End page <pre></pre><section id="fallback"><div> This is a .server (20ms) async component that was very long ... <div id="async-server-component-count">42</div><div class="sugar-counter"> Sugar Counter 12 x 1 = 12 <button> Inc </button></div><!--[--><div style="display: contents;" data-island-slot="default"><!--teleport start--><!--teleport end--></div><!--]--></div></section><section id="no-fallback"><div> This is a .server (20ms) async component that was very long ... <div id="async-server-component-count">42</div><div class="sugar-counter"> Sugar Counter 12 x 1 = 12 <button> Inc </button></div><!--[--><div style="display: contents;" data-island-slot="default"><!--teleport start--><!--teleport end--></div><!--]--></div></section><div> ServerWithClient.server.vue : <p>count: 0</p> This component should not be preloaded <div><!--[--><div>a</div><div>b</div><div>c</div><!--]--></div> This is not interactive <div class="sugar-counter"> Sugar Counter 12 x 1 = 12 <button> Inc </button></div><div class="interactive-component-wrapper" style="border:solid 1px red;"> The component below is not a slot but declared as interactive <!--[--><div style="display: contents;" data-island-component></div><!--teleport start--><!--teleport end--><!--]--></div></div>"')
    }
    expect(text).toContain('async component that was very long')

    await page.waitForFunction(() => (document.querySelector('#no-fallback') as HTMLElement)?.innerText?.includes('async component'))
    await page.waitForFunction(() => (document.querySelector('#fallback') as HTMLElement)?.innerText?.includes('async component'))

    await page.close()
  })

  it('/server-page', async () => {
    const html = await $fetch<string>('/server-page')
    expect(html.match(/Hello this is a server page/g)).toHaveLength(1)
    expect(html).toContain('<meta name="author" content="Nuxt">')
    expect(html).toContain('plugin-style')
    // https://github.com/nuxt/nuxt/issues/34482
    expect(html).toContain('<title>Server Page - Fixture</title>')
    expect(html).toContain('data-internal')

    const clientPageHtml = await $fetch<string>('/')
    expect(clientPageHtml).not.toContain('data-internal')
  })

  it('/server-page - should preserve title after hydration', async () => {
    const { page } = await renderPage('/server-page')
    await page.waitForLoadState('networkidle')
    expect(await page.title()).toBe('Server Page - Fixture')
    await page.close()
  })

  it('/server-page - client side navigation', async () => {
    const { page } = await renderPage('/')
    await page.getByText('to server page').click()
    await page.waitForLoadState('networkidle')

    expect(await page.innerHTML('head')).toContain('<meta name="author" content="Nuxt">')
    await page.close()
  })

  it('/server-page - links inside islands use client-side navigation', async () => {
    const { page } = await renderPage('/server-page')
    await page.evaluate(() => { (window as any).__islandNavMarker = true })

    await page.click('#island-link-server-page')
    await page.locator('#server-page-with-nuxtpage').waitFor()
    expect(page.url()).toContain('/server-page-with-nuxtpage')
    expect(await page.evaluate(() => (window as any).__islandNavMarker)).toBe(true)

    await page.goBack()
    await page.locator('#island-link-home').waitFor()
    await page.click('#island-link-home')
    await page.locator('#islands').waitFor()
    expect(await page.evaluate(() => (window as any).__islandNavMarker)).toBe(true)

    await page.close()
  })

  it('/server-page - island links are prefetched when visible', async () => {
    const { page } = await renderPage('/server-page')
    await page.waitForFunction(() => (window as any).__prefetchedLinks?.includes('/server-page-with-nuxtpage'))
    await page.close()
  })

  it('/server-page - island links with `replace` do not add a history entry', async () => {
    const { page } = await renderPage('/')
    await page.getByText('to server page').click()
    await page.locator('#island-link-replace').waitFor()
    await page.click('#island-link-replace')
    await page.locator('#server-page-with-nuxtpage').waitFor()

    await page.goBack()
    await page.locator('#islands').waitFor()
    expect(page.url().endsWith('/')).toBe(true)

    await page.close()
  })

  it('/server-page - island response is prefetched by NuxtLink', async () => {
    const { page, requests } = await renderPage('/')
    await page.waitForLoadState('networkidle')

    const isServerPageIsland = (req: string) => /^\/__nuxt_island\/page_server-page_/.test(req)

    // in dev, links do not prefetch their pages, so the island is fetched on navigation
    expect(requests.some(isServerPageIsland)).toBe(!isDev)
    requests.length = 0

    await page.getByText('to server page').click()
    await page.waitForFunction(() => !!document.head.querySelector('meta[name="author"][content="Nuxt"]'))

    expect(requests.some(isServerPageIsland)).toBe(isDev)
    await page.close()
  })

  it('/server-page-with-nuxtpage/child renders the parent server page with the child route', async () => {
    const html = await $fetch<string>('/server-page-with-nuxtpage/child')
    expect(html).toContain('id="server-page-with-nuxtpage"')
    expect(html).toContain('id="server-page-with-nuxtpage-child"')
    expect(html).toContain('Child body')
  })

  it('/server-page-with-nuxtpage renders the parent without recursing into itself', async () => {
    const html = await $fetch<string>('/server-page-with-nuxtpage')
    expect(html).toContain('id="server-page-with-nuxtpage"')
    expect(html).toContain('Parent body')
  })

  // https://github.com/nuxt/nuxt/issues/31510
  it.skipIf(isWebpack)('applies scoped styles to server component slots', async () => {
    const { page } = await renderPage('/slotted-styles')

    try {
      const slotted = page.locator('#slotted-style-in-server')
      expect(await slotted.count()).toBe(1)

      const slottedStyles = await slotted.evaluate((element) => {
        const scopeIds = element.getAttributeNames().filter(attribute => attribute.startsWith('data-v-'))
        return {
          backgroundColor: getComputedStyle(element).backgroundColor,
          color: getComputedStyle(element).color,
          hasParentScopeId: scopeIds.some(attribute => !attribute.endsWith('-s')),
          hasSlottedScopeId: scopeIds.some(attribute => attribute.endsWith('-s')),
        }
      })
      expect(slottedStyles).toEqual({
        backgroundColor: 'rgb(4, 5, 6)',
        color: 'rgb(1, 2, 3)',
        hasParentScopeId: true,
        hasSlottedScopeId: true,
      })
    } finally {
      await page.close()
    }
  })
})

describe('component islands', () => {
  it.skipIf(!once)('renders components with route', async () => {
    const result = await $fetch<NuxtIslandResponse>(islandURL('RouteComponent', { context: { url: '/foo' } }))

    result.html = result.html.replace(/ data-island-uid="[^"]*"/g, '')
    result.head.link ||= []
    result.head.style ||= []
    delete result.id

    expect(result).toMatchInlineSnapshot(`
      {
        "head": {
          "link": [],
          "style": [],
        },
        "html": "<pre data-island-uid>    Route: /foo
        </pre>",
      }
    `)
  })

  it.skipIf(!oncePerBuild)('render async component', async () => {
    const result = await $fetch<NuxtIslandResponse>(islandURL('LongAsyncComponent', { props: { count: 3 } }))
    result.head.link ||= []
    result.head.style ||= []
    result.html = result.html.replaceAll(/ (?:data-island-uid|data-island-component)="[^"]*"/g, '')
    delete result.id
    expect(result).toMatchInlineSnapshot(`
      {
        "head": {
          "link": [],
          "style": [],
        },
        "html": "<div data-island-uid><div> count is above 2 </div><!--[--><div style="display: contents;" data-island-uid data-island-slot="default"><!--teleport start--><!--teleport end--></div><!--]--> that was very long ... <div id="long-async-component-count">3</div>  <!--[--><div style="display: contents;" data-island-uid data-island-slot="test"><!--teleport start--><!--teleport end--></div><!--]--><p>hello world !!!</p><!--[--><div style="display: contents;" data-island-uid data-island-slot="hello"><!--teleport start--><!--teleport end--></div><!--teleport start--><!--teleport end--><!--]--><!--[--><div style="display: contents;" data-island-uid data-island-slot="fallback"><!--teleport start--><!--teleport end--></div><!--teleport start--><!--teleport end--><!--]--></div>",
        "slots": {
          "default": {
            "props": [],
          },
          "fallback": {
            "fallback": "<!--teleport start anchor--><!--[--><div style="display:contents;"><div>fall slot -- index: 0</div><div class="fallback-slot-content"> wonderful fallback </div></div><div style="display:contents;"><div>back slot -- index: 1</div><div class="fallback-slot-content"> wonderful fallback </div></div><!--]--><!--teleport anchor-->",
            "props": [
              {
                "t": "fall",
              },
              {
                "t": "back",
              },
            ],
          },
          "hello": {
            "fallback": "<!--teleport start anchor--><!--[--><div style="display:contents;"><div> fallback slot -- index: 0</div></div><div style="display:contents;"><div> fallback slot -- index: 1</div></div><div style="display:contents;"><div> fallback slot -- index: 2</div></div><!--]--><!--teleport anchor-->",
            "props": [
              {
                "t": 1,
              },
              {
                "t": 2,
              },
              {
                "t": 3,
              },
            ],
          },
          "test": {
            "props": [
              {
                "count": 3,
              },
            ],
          },
        },
      }
    `)
  })

  it.skipIf(!oncePerBuild)('render .server async component', async () => {
    const result = await $fetch<NuxtIslandResponse>(islandURL('AsyncServerComponent', { props: { count: 2 } }))
    result.head.link ||= []
    result.head.style ||= []
    result.props = {}
    result.components = {}
    result.slots = {}
    result.html = result.html.replaceAll(/ (?:data-island-uid|data-island-component)="[^"]*"/g, '')
    delete result.id

    expect(result).toMatchInlineSnapshot(`
      {
        "components": {},
        "head": {
          "link": [],
          "style": [],
        },
        "html": "<div data-island-uid> This is a .server (20ms) async component that was very long ... <div id="async-server-component-count">2</div><div class="sugar-counter"> Sugar Counter 12 x 1 = 12 <button> Inc </button></div><!--[--><div style="display: contents;" data-island-uid data-island-slot="default"><!--teleport start--><!--teleport end--></div><!--]--></div>",
        "props": {},
        "slots": {},
      }
    `)
  })

  if (!isWebpack) {
    it.skipIf(!oncePerBuild)('render server component with selective client hydration', async () => {
      const result = await $fetch<NuxtIslandResponse>(islandURL('ServerWithClient'))
      const { components } = result
      result.components = {}
      result.slots = {}
      result.html = result.html.replace(/data-island-component="[^"]*"/g, 'data-island-component')

      const teleportsEntries = Object.entries(components || {})

      result.head.link ||= []
      result.head.style ||= []
      delete result.id

      expect(result).toMatchInlineSnapshot(`
        {
          "components": {},
          "head": {
            "link": [],
            "style": [],
          },
          "html": "<div data-island-uid> ServerWithClient.server.vue : <p>count: 0</p> This component should not be preloaded <div><!--[--><div>a</div><div>b</div><div>c</div><!--]--></div> This is not interactive <div class="sugar-counter"> Sugar Counter 12 x 1 = 12 <button> Inc </button></div><div class="interactive-component-wrapper" style="border:solid 1px red;"> The component below is not a slot but declared as interactive <!--[--><div style="display: contents;" data-island-uid data-island-component></div><!--teleport start--><!--teleport end--><!--]--></div></div>",
          "slots": {},
        }
      `)
      expect(teleportsEntries).toHaveLength(1)
      expect(teleportsEntries[0]![1].props).toMatchInlineSnapshot(`
        {
          "multiplier": 1,
        }
      `)
      expect(teleportsEntries[0]![1].html).toMatchInlineSnapshot(`"<div class="sugar-counter"> Sugar Counter 12 x 1 = 12 <button> Inc </button></div><!--teleport anchor-->"`)
    })
  }

  it.skipIf(!oncePerBuild)('renders pure components', async () => {
    const result = await $fetch<NuxtIslandResponse>(islandURL('PureComponent', {
      props: {
        bool: false,
        number: 3487,
        str: 'something',
        obj: { foo: 42, bar: false, me: 'hi' },
      },
    }))
    result.html = result.html.replace(/ data-island-uid="[^"]*"/g, '')

    if (isDev) {
      const fixtureDir = normalize(fixturePath('server-components'))
      for (const key in result.head) {
        if (key === 'link') {
          result.head[key] = result.head[key]?.map((h) => {
            h.href &&= (h.href).replace(fixtureDir, '/<rootDir>').replaceAll('//', '/')
            return h
          })
        }
      }
    }

    if (!isDev) {
      expect(normaliseIslandResult(result).head).toMatchInlineSnapshot(`
        {
          "style": [
            {
              "innerHTML": "pre[data-v-xxxxx]{color:#00f}",
            },
          ],
        }
      `)
    } else if (isWebpack) {
      // island CSS is delivered by the vite dev server module graph, which webpack/rspack have no
      // equivalent for in dev: https://github.com/nuxt/nuxt/issues/35573
      expect(result.head.link).toBeUndefined()
      expect(result.head.style).toBeUndefined()
    } else {
      if (result.head.link?.[0]?.href) {
        result.head.link[0].href = result.head.link[0].href.replace(/scoped=[^?&]+/, 'scoped=xxxxx')
      }

      expect(result.head).toMatchInlineSnapshot(`
        {
          "link": [
            {
              "crossorigin": true,
              "href": "/_nuxt/components/islands/PureComponent.vue?vue&type=style&index=0&scoped=xxxxx&lang.css",
              "rel": "stylesheet",
            },
          ],
        }
      `)
    }

    expect(result.html.replace(/data-v-\w+|"|<!--.*-->/g, '').replace(/data-island-uid="[^"]"/g, '')).toMatchInlineSnapshot(`
      "<div data-island-uid > Was router enabled: true <br > Props: <pre >{
        number: 3487,
        str: something,
        obj: {
          foo: 42,
          bar: false,
          me: hi
        },
        bool: false
      }</pre></div>"
    `)
  })

  it.skipIf(!oncePerBuild)('test client-side navigation', async () => {
    const { page } = await renderPage('/')
    await page.click('#islands', { timeout: STEP_TIMEOUT })
    await page.waitForFunction(() => window.useNuxtApp?.()._route.fullPath === '/islands', undefined, { timeout: STEP_TIMEOUT })

    const islandRequest = page.waitForResponse(response => response.url().includes('/__nuxt_island/') && response.status() === 200, { timeout: STEP_TIMEOUT })
    await page.locator('#increase-pure-component').click({ timeout: STEP_TIMEOUT })
    await islandRequest

    await page.locator('#slot-in-server').getByText('Slot with in .server component').waitFor({ timeout: STEP_TIMEOUT })
    await page.locator('#test-slot').getByText('Slot with name test').waitFor({ timeout: STEP_TIMEOUT })

    // test islands update
    expect(await page.locator('.box').first().innerHTML()).toContain('"number": 101,')
    const islandRequests = [
      page.waitForResponse(response => response.url().includes('/__nuxt_island/LongAsyncComponent') && response.status() === 200, { timeout: STEP_TIMEOUT }),
      page.waitForResponse(response => response.url().includes('/__nuxt_island/AsyncServerComponent') && response.status() === 200, { timeout: STEP_TIMEOUT }),
    ]
    await page.locator('#update-server-components').click({ timeout: STEP_TIMEOUT })
    await Promise.all(islandRequests)

    await page.locator('#long-async-component-count').getByText('1').waitFor({ timeout: STEP_TIMEOUT })

    // test islands slots interactivity
    await page.locator('#first-sugar-counter button').click({ timeout: STEP_TIMEOUT })
    expect(await page.locator('#first-sugar-counter').innerHTML()).toContain('Sugar Counter 13')

    if (!isWebpack) {
      // test client component interactivity
      expect(await page.locator('.interactive-component-wrapper').innerHTML()).toContain('Sugar Counter 12')
      await page.locator('.interactive-component-wrapper button').click({ timeout: STEP_TIMEOUT })
      expect(await page.locator('.interactive-component-wrapper').innerHTML()).toContain('Sugar Counter 13')
    }

    await page.close()
  })

  it.skipIf(!oncePerBuild)('render island page', async () => {
    const { page } = await renderPage('/')

    const islandPageRequest = page.waitForRequest((req) => {
      return req.url().includes('/__nuxt_island/page_server-page')
    })
    await page.getByText('to server page').click()
    await islandPageRequest
    await page.locator('#server-page').waitFor()
    await page.close()
  })

  it.skipIf(!once)('should render an island shared by prerendered pages only once', async () => {
    const [a, b] = await Promise.all([
      $fetch<string>('/prerender/island-a'),
      $fetch<string>('/prerender/island-b'),
    ])
    const renderId = (html: string) => html.match(/id="prerender-dedupe"[^>]*>([^<]*)</)?.[1]?.trim()

    expect(renderId(a)).toBeTruthy()
    expect(renderId(a)).toBe(renderId(b))
  })

  it.skipIf(!errorProjects)('should show error on 404 error for server pages during client navigation', async () => {
    const { page } = await renderPage('/')
    await page.click('[href="/server-components/lost-page"]')
    await page.getByText('This is the error page').waitFor()
    await page.close()
  })
})

const pureProps = { bool: false, number: 1, str: 's', obj: {} }

function islandURLWithHash (props: string, hashedProps: Record<string, unknown> | string = props, name = 'PureComponent') {
  return withQuery(`/__nuxt_island/${name}_${getIslandHash({ name, props: hashedProps })}.json`, { props })
}

describe.skipIf(!oncePerServer)('hash binding', () => {
  it.each([
    ['props matching the hash', islandURL('PureComponent', { props: pureProps })],
    ['props that change during JSON serialization', islandURL('PureComponent', { props: { ...pureProps, obj: { optional: undefined, callback: () => {}, items: [undefined] } } })],
    // external island clients such as `@nuxtjs/og-image` send `JSON.stringify(props)`
    ['props serialized by an external client', islandURLWithHash(JSON.stringify(pureProps))],
  ])('accepts a request with %s', async (_, url) => {
    expect((await fetch(url)).status).toBe(200)
  })

  it.each([
    ['a fabricated hash', withQuery('/__nuxt_island/PureComponent_deadbeefcafef00d.json', { props: JSON.stringify(pureProps) })],
    ['no hash segment in the URL', withQuery('/__nuxt_island/PureComponent.json', { props: JSON.stringify(pureProps) })],
    ['array props whose indexed form matches the hash', islandURLWithHash(JSON.stringify([3, 0, 3]), { 0: 3, 1: 0, 2: 3 })],
    ['primitive props', islandURLWithHash('false', {})],
    ['null props', islandURLWithHash('null', {})],
  ])('rejects a request with %s', async (_, url) => {
    expect((await fetch(url)).status).toBe(400)
  })

  it('rejects a request whose URL hash was computed over different props', async () => {
    const url = islandURL('PureComponent', {
      props: { bool: false, number: 1, str: 's', obj: {} },
    })
    const tampered = url.replace(/props=[^&]+/, 'props=' + encodeURIComponent(JSON.stringify({
      bool: true, number: 999, str: '<script>x</script>', obj: { evil: true },
    })))
    const res = await fetch(tampered)
    expect(res.status).toBe(400)
  })
})

describe.skipIf(!oncePerServer)('denial-of-service protections', () => {
  it('rejects an oversized island body before hashing', async () => {
    const props = JSON.stringify(Object.fromEntries(Array.from({ length: 150_000 }, (_, i) => [`k${i}`, i])))
    expect(props.length).toBeGreaterThan(MAX_ISLAND_BODY_BYTES)
    const res = await fetch('/__nuxt_island/PureComponent_deadbeef.json', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ props }),
    })
    expect(res.status).toBe(413)
  })

  // The dev servers read the body before the island handler does.
  // TODO: run on nitro v3 once the cap is synced from main to `packages/nitro-v3-server`
  it.skipIf(isDev || isNitroV3)('stops reading a chunked body without an end', async () => {
    const { hostname, port } = new URL(url('/'))
    const chunk = `10000\r\n${'x'.repeat(0x10000)}\r\n`
    const limit = 16 * MAX_ISLAND_DRAIN_BYTES
    let received = ''
    const sent = await new Promise<number>((resolve) => {
      const socket = connect(Number(port), hostname)
      let sent = 0
      const write = () => {
        while (!socket.destroyed && sent < limit) {
          sent += chunk.length
          if (!socket.write(chunk)) { return }
        }
        if (sent >= limit) { socket.destroy() }
      }
      socket.on('data', (data) => { received += data.toString() })
      socket.on('drain', write)
      socket.on('error', () => {})
      socket.on('close', () => resolve(sent))
      socket.on('connect', () => {
        socket.write(`POST /__nuxt_island/PureComponent_deadbeef.json HTTP/1.1\r\nHost: ${hostname}:${port}\r\nContent-Type: application/json\r\nTransfer-Encoding: chunked\r\n\r\n`)
        write()
      })
    })
    expect(received).toContain('HTTP/1.1 413')
    expect(sent).toBeLessThan(limit)
    expect((await fetch('/')).status).toBe(200)
  })

  it('keeps the connection usable after rejecting an oversized body', async () => {
    const { hostname, port } = new URL(url('/'))
    const oversized = 'x'.repeat(MAX_ISLAND_DRAIN_BYTES)
    const nested = `{"props":${'['.repeat(500)}${']'.repeat(500)}}`
    const request = (body: string) => [
      'POST /__nuxt_island/PureComponent_deadbeef.json HTTP/1.1',
      `Host: ${hostname}:${port}`,
      'Content-Type: application/json',
      `Content-Length: ${Buffer.byteLength(body)}`,
      '',
      body,
    ].join('\r\n')

    const statuses = await new Promise<string[]>((resolve, reject) => {
      const socket = connect(Number(port), hostname)
      let received = ''
      socket.on('data', (chunk) => {
        received += chunk.toString()
        // the status line is not necessarily at the start of a line: an error body that does not
        // end in a newline leaves the next response's status line glued to it on the wire
        const statuses = [...received.matchAll(/HTTP\/1\.1 (\d{3})/g)].map(m => m[1]!)
        if (statuses.length === 2) {
          socket.end()
          resolve(statuses)
        }
      })
      socket.on('error', reject)
      socket.on('close', () => reject(new Error(`connection closed after: ${received.split('\r\n')[0]}`)))
      socket.on('connect', () => {
        socket.write(request(oversized))
        socket.write(request(nested))
      })
    })

    expect(statuses).toEqual(['413', '400'])
  })

  it('rejects an oversized chunked island body without content-length', async () => {
    const chunk = JSON.stringify(Object.fromEntries(Array.from({ length: 10_000 }, (_, i) => [`k${i}`, i])))
    const body = new ReadableStream<Uint8Array>({
      start (controller) {
        for (let i = 0; i < 20; i++) {
          controller.enqueue(new TextEncoder().encode(chunk))
        }
        controller.close()
      },
    })
    const res = await fetch('/__nuxt_island/PureComponent_deadbeef.json', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body,
      // @ts-expect-error `duplex` is required for a streamed request body but missing from the types
      duplex: 'half',
    })
    expect(res.status).toBe(413)
  })

  it('rejects a deeply nested island body before hashing', async () => {
    const res = await fetch('/__nuxt_island/PureComponent_deadbeef.json', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: `{"props":${'['.repeat(500)}${']'.repeat(500)}}`,
    })
    expect(res.status).toBe(400)
  })

  it('still accepts a well-formed small island body', async () => {
    const name = 'PureComponent'
    const hashId = getIslandHash({ name, props: serializeIslandProps(pureProps) })
    const res = await fetch(`/__nuxt_island/${name}_${hashId}.json`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ props: serializeIslandProps(pureProps) }),
    })
    expect(res.status).toBe(200)
  })
})

describe.skipIf(!oncePerBuild)('v-for bounds in islands', () => {
  // Bounds both the plain-element path (`ssrRenderList`) and the slot path (`vforToArray`).
  // The webpack dev build does not apply the islands transform to the compiled template (see the
  // `it.fails` island tests above), so neither the bound nor the slot teleport is present there.
  it.skipIf(isWebpack && isDev)('bounds plain and slot v-for over a large-integer prop', async () => {
    const result = await $fetch<NuxtIslandResponse>(islandURL('BoundedVForComponent', { props: { count: 10_000_000 } }))
    expect(result.html.match(/class="plain-item"/g)?.length ?? 0).toBe(MAX_VFOR_LENGTH)
    expect(result.slots?.loop?.props?.length ?? 0).toBe(MAX_VFOR_LENGTH)
    expect(result.slots?.loop?.fallback?.match(/class="slot-item"/g)?.length ?? 0).toBe(MAX_VFOR_LENGTH)
  })

  it.skipIf(isWebpack && isDev)('renders a small v-for prop unchanged', async () => {
    const result = await $fetch<NuxtIslandResponse>(islandURL('BoundedVForComponent', { props: { count: 3 } }))
    expect(result.html.match(/class="plain-item"/g)?.length ?? 0).toBe(3)
    expect(result.slots?.loop?.props?.length ?? 0).toBe(3)
    expect(result.slots?.loop?.fallback?.match(/class="slot-item"/g)?.length ?? 0).toBe(3)
  })

  it.each([
    ['BoundedVForPug', 'pug-item'],
    ['BoundedVForSrc', 'src-item'],
    ['BoundedVForSpaced', 'spaced-item'],
    ['BoundedVForForwarded', 'row-item'],
  ])('bounds a large-integer v-for in %s', async (name, className) => {
    const result = await $fetch<NuxtIslandResponse>(islandURL(name, { props: { count: 10_000_000 } }))
    expect(result.html.match(new RegExp(`class="${className}"`, 'g'))?.length ?? 0).toBe(MAX_VFOR_LENGTH)
  })

  it('does not bound a large-integer v-for outside island renders', async () => {
    const html = await $fetch<string>(`/row-list?rows=${MAX_VFOR_LENGTH + 1}`)
    expect(html.match(/class="row-item"/g)?.length ?? 0).toBe(MAX_VFOR_LENGTH + 1)
  })
})

describe.skipIf(!once)('hash/render input alignment', () => {
  it('ignores data-v-* props so the same hashId yields identical HTML', async () => {
    const plain = await $fetch<NuxtIslandResponse>(islandURLWithHash(JSON.stringify(pureProps), serializeIslandProps(pureProps)))
    const withScopeMarkers = await $fetch<NuxtIslandResponse>(islandURLWithHash(JSON.stringify({ ...pureProps, 'data-v-abc123': '', 'data-v-def456': '' }), serializeIslandProps(pureProps)))

    expect(withScopeMarkers.html).not.toContain('data-v-abc123')
    expect(withScopeMarkers.html).toBe(plain.html)
  })
})

describe.skipIf(!oncePerServer)('reserved island prop keys', () => {
  // Without `vue.runtimeCompiler` a `template` value is inert, so data that merely contains
  // that key (e.g. CMS content) must still render.
  it('allows a nested template key when the runtime compiler is disabled', async () => {
    const props = { content: { template: 'blog' } }
    const result = await $fetch<NuxtIslandResponse>(islandURL('PureComponent', { props }))
    expect(result.html).toBeTruthy()
  })

  it('rejects a top-level `as` prop the island does not declare', async () => {
    const res = await fetch(islandURL('PureComponent', { props: { as: 'iframe' } }))
    expect(res.status).toBe(400)
    // the reason is fixed, so a caller cannot probe which islands declare which props
    const body = await res.text()
    expect(body).toContain('Invalid island request props')
    expect(body).not.toContain('declare')
  })

  it('rejects a top-level `hasOwnProperty` prop and keeps rendering attributes afterwards', async () => {
    for (const name of ['CustomElementRoot', 'ForwardedAttrsRoot']) {
      for (const key of ['hasOwnProperty', '^hasOwnProperty']) {
        const res = await fetch(islandURL(name, { props: { [key]: 'x' } }))
        expect(res.status).toBe(400)
      }
    }

    const result = await $fetch<NuxtIslandResponse>(islandURL('CustomElementRoot', { props: { title: 'ok' } }))
    expect(result.html).toContain('title="ok"')
  })

  it('renders a top-level `as` prop the island declares', async () => {
    const result = await $fetch<NuxtIslandResponse>(islandURL('AsPropComponent', { props: { as: 'section' } }))
    expect(result.html).toContain('as: section')
  })
})

describe.skipIf(!oncePerServer)('page-island middleware', () => {
  it('runs page middleware and honours redirects for `page_*` islands', async () => {
    const res = await fetch(islandURL('page_gated-server-page', {
      context: { url: '/gated-server-page' },
    }), { redirect: 'manual' })
    // page middleware calls `navigateTo('/login', { redirectCode: 302 })`
    expect(res.status).toBe(302)
    expect(res.headers.get('location')).toContain('/login')
    const body = await res.text()
    expect(body).not.toContain('SUPER-SECRET-PAGE-ISLAND-BODY')
    // this asserts the island handler fires `app:rendered` even when middleware short-circuits response
    expect(res.headers.get('set-cookie')).toContain('island-auth-marker=set-from-island-middleware')
  })

  it('honours `redirect` route rules for `page_*` islands', async () => {
    const res = await fetch(islandURL('page_redirected-server-page', {
      context: { url: '/redirected-server-page' },
    }), { redirect: 'manual' })
    expect(res.status).toBe(302)
    expect(res.headers.get('location')).toBe('/server-page')
    const body = await res.text()
    expect(body).not.toContain('REDIRECTED-PAGE-ISLAND-BODY')
  })

  it('still renders unguarded `page_*` islands', async () => {
    const res = await fetch(islandURL('page_server-page', {
      context: { url: '/server-page' },
    }))
    expect(res.status).toBe(200)
    const body = await res.json() as NuxtIslandResponse
    expect(body.html).toContain('Hello this is a server page')
  })

  it('runs `appMiddleware` route rules for `page_*` islands', async () => {
    const res = await fetch(islandURL('page_gated-reports-slug', {
      context: { url: '/gated-reports/payroll' },
    }), { redirect: 'manual' })
    expect(res.status).toBe(302)
    expect(res.headers.get('location')).toContain('/login')
    expect(await res.text()).not.toContain('GATED-REPORT')
  })

  it.each([
    '/gated-reports/payroll/../..',
    '/gated-reports/payroll/%2e%2e/%2E%2e',
    '/gated-reports/payroll/./.%2e/..?x=1',
    '/gated-reports/payroll/../..#x',
  ])('rejects a `page_*` island whose url has dot segments: %s', async (url) => {
    const res = await fetch(islandURL('page_gated-reports-slug', { context: { url } }), { redirect: 'manual' })
    expect(res.status).toBe(nitroMajor === 3 ? 302 : 400)
    expect(await res.text()).not.toContain('GATED-REPORT')
  })

  it('rejects a `page_*` island whose url routes to a different page', async () => {
    // Forging `page_gated-server-page` with `url=/server-page` would render the gated
    // page's HTML while running the (empty) middleware for the unguarded page.
    const res = await fetch(islandURL('page_gated-server-page', {
      context: { url: '/server-page' },
    }), { redirect: 'manual' })
    expect(res.status).toBe(400)
    const body = await res.text()
    expect(body).not.toContain('SUPER-SECRET-PAGE-ISLAND-BODY')
  })
})

describe.skipIf(!oncePerServer)('island request headers', () => {
  it('forwards the page request headers to the island subrequest', async () => {
    const html = await $fetch<string>('/island-headers', {
      headers: {
        cookie: 'session=alice',
        authorization: 'Bearer alice-token',
      },
    })

    expect(html).toContain('<span id="page-cookie">session=alice</span>')
    expect(html).toContain('<span id="island-cookie">session=alice</span>')
    expect(html).toContain('<span id="island-authorization">Bearer alice-token</span>')
  })

  it('does not forward headers from a different request', async () => {
    const html = await $fetch<string>('/island-headers', { headers: { cookie: 'session=bob' } })
    expect(html).toContain('<span id="island-cookie">session=bob</span>')
    expect(html).toContain('<span id="island-authorization">none</span>')

    const anonymous = await $fetch<string>('/island-headers')
    expect(anonymous).toContain('<span id="island-cookie">none</span>')
    expect(anonymous).toContain('<span id="island-authorization">none</span>')
  })

  it('does not forward conditional or range headers to the island subrequest', async () => {
    const future = new Date(Date.now() + 24 * 60 * 60 * 1000).toUTCString()
    const html = await $fetch<string>('/island-headers', {
      headers: {
        'cookie': 'session=alice',
        'if-match': '*',
        'if-modified-since': future,
        'if-none-match': '*',
        'if-range': future,
        'if-unmodified-since': future,
        'range': 'bytes=0-1',
      },
    })

    expect(html).toContain('<span id="island-cookie">session=alice</span>')
    expect(html).toMatch(/<pre id="island-conditional-headers"[^>]*>\{\}<\/pre>/)
  })
})

describe.skipIf(!once)('island head', () => {
  it('applies useHeadSafe rules to the island response', async () => {
    const result = await $fetch<NuxtIslandResponse>(islandURL('SafeHead'))
    expect(result.head.meta).toEqual([
      { name: 'island-trusted-meta', content: 'trusted' },
      { name: 'island-safe-meta', content: 'safe' },
    ])
    expect(result.head.bodyAttrs).toEqual({ class: 'island-safe-body' })
    expect(JSON.stringify(result.head)).not.toContain('__islandUnsafe')
  })

  it('applies useHeadSafe rules to island head when server rendering the page', async () => {
    const html = await $fetch<string>('/island-safe-head')
    expect(html).toContain('<meta name="island-trusted-meta" content="trusted">')
    expect(html).toContain('<meta name="island-safe-meta" content="safe">')
    expect(html).toContain('island-safe-body')
    expect(html).not.toContain('__islandUnsafe')
  })

  it('applies useHeadSafe rules to island head after hydration', async () => {
    const { page } = await renderPage('/island-safe-head')
    await page.locator('#safe-head-island').waitFor()
    await page.waitForLoadState('networkidle')
    expect(await page.evaluate(() => (window as any).__islandUnsafe)).toBeUndefined()
    expect(await page.locator('body').getAttribute('onload')).toBeNull()
    expect(await page.locator('body').getAttribute('class')).toContain('island-safe-body')
    expect(await page.content()).not.toContain('__islandUnsafe')
    await page.close()
  })

  it('applies useHeadSafe rules to island head on client-side navigation', async () => {
    const { page } = await renderPage('/')
    await page.evaluate(() => (window as any).useNuxtApp?.().$router.push('/island-safe-head'))
    await page.locator('#safe-head-island').waitFor()
    await page.waitForFunction(() => document.querySelector('meta[name="island-safe-meta"]'))
    expect(await page.evaluate(() => (window as any).__islandUnsafe)).toBeUndefined()
    expect(await page.locator('body').getAttribute('onload')).toBeNull()
    expect(await page.content()).not.toContain('__islandUnsafe')
    await page.close()
  })
})

describe.skipIf(!oncePerBuild || isDev || isWebpack)('regressions', () => {
  // https://github.com/nuxt/nuxt/issues/26527
  it('renders <Counter nuxt-client /> when nested two levels deep in server components', async () => {
    const { page } = await renderPage('/nested-nuxt-client')

    await page.locator('.server-inner-counter .sugar-counter button').waitFor({ timeout: 5_000 })
    await page.locator('.universal-counter .sugar-counter button').waitFor({ timeout: 5_000 })

    await page.locator('.server-inner-counter .sugar-counter button').click()
    expect(await page.locator('.server-inner-counter .sugar-counter').innerText()).toContain('Sugar Counter 13')

    await page.close()
  })

  // https://github.com/nuxt/nuxt/issues/32251
  it('does not produce hydration mismatches with selectiveClient: "deep" on slot-using components', async () => {
    const { page, consoleLogs } = await renderPage('/selective-client-slots')

    await page.locator('#slotted').waitFor()
    expect(consoleLogs.filter(l => l.type === 'error' && l.text.includes('Hydration'))).toEqual([])

    await page.close()
  })

  // https://github.com/nuxt/nuxt/issues/32537
  it('keeps a leaving page\'s useHead styles applied throughout pageTransition leave', async () => {
    const { page } = await renderPage('/page-transition-style/red')

    const redLocator = page.locator('.red-page')
    await redLocator.waitFor()
    expect(await redLocator.evaluate(el => getComputedStyle(el).backgroundColor)).toBe('rgb(255, 0, 0)')

    // sample the leaving page's background on every frame of the leave transition
    await page.evaluate(() => {
      const w = window as unknown as { __samples?: Array<{ bg: string | null, hasLeave: boolean | null }> }
      w.__samples = []
      const start = performance.now()
      const tick = () => {
        const el = document.querySelector('.red-page')
        w.__samples!.push({
          bg: el ? getComputedStyle(el).backgroundColor : null,
          hasLeave: el ? el.classList.contains('page-leave-active') : null,
        })
        if (performance.now() - start < 600) { requestAnimationFrame(tick) }
      }
      ;(document.querySelector('#to-blue') as HTMLAnchorElement).click()
      requestAnimationFrame(tick)
    })

    await page.locator('.blue-page').waitFor()

    const samples = await page.evaluate(() => (window as unknown as { __samples: Array<{ bg: string | null, hasLeave: boolean | null }> }).__samples)
    const leaveSamples = samples.filter(s => s.hasLeave)
    expect(leaveSamples.length).toBeGreaterThan(0)
    expect(leaveSamples.every(s => s.bg === 'rgb(255, 0, 0)')).toBe(true)

    await page.close()
  })
})

function normaliseIslandResult (result: NuxtIslandResponse) {
  if (result.head.style) {
    for (const style of result.head.style) {
      if (typeof style !== 'string') {
        style.innerHTML &&=
          (style.innerHTML as string)
            .replace(/data-v-[a-z0-9]+/g, 'data-v-xxxxx')
          // Vite 6 enables CSS minify by default for SSR
            .replace(/blue/, '#00f')
        style.key &&= style.key.replace(/-[a-z0-9]+$/i, '')
      }
    }
  }
  return result
}
