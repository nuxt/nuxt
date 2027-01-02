import { readFile, readdir } from 'node:fs/promises'
import type { Page, Route } from 'playwright-core'
import { describe, expect, it, vi } from 'vitest'
import { joinURL } from 'ufo'
import { isCI, isWindows } from 'std-env'
import { join } from 'pathe'
import { $fetch, createPage, fetch, startServer, url, useTestContext } from '@nuxt/test-utils/e2e'
import { $fetchComponent } from '@nuxt/test-utils/experimental'

import { asyncContext, builder, isBuilt, isDev, isNitropack, isTestingAppManifest, isWebpack, legacyComponentResolution, runsOnceInMatrix as once, runsOncePerBuildInMatrix as oncePerBuild, runsOncePerEnvInMatrix as oncePerEnv } from './matrix'
import { expectNoClientErrors, gotoPath, parseData, parsePayloadFile, renderPage, setupFixture } from './utils'

const legacyVariant = legacyComponentResolution
/** The built vite projects with and without the app manifest, for client navigation and payloads. */
const oncePerManifest = !legacyVariant && builder === 'vite' && isBuilt && !asyncContext
/** The built vite projects with and without async context. */
const oncePerContext = !legacyVariant && builder === 'vite' && isBuilt && isTestingAppManifest
/** Projects asserting on component resolution, including the legacy component resolution variant. */
const componentProjects = oncePerBuild || legacyComponentResolution

const runsInProject = oncePerEnv || oncePerManifest || oncePerContext || componentProjects

const appSecret = 'nuxt-runtime-app-secret-test-value'

await setupFixture('basic', runsInProject, {
  browser: true,
  env: {
    NUXT_APP_SECRET: appSecret,
  },
  ...isDev
    ? {}
    : {
        nuxtConfig: {
          hooks: {
            'modules:done' () {
              // TODO: investigate whether to upstream a fix to vite-plugin-vue or nuxt/test-utils
              // Vite reads its `isProduction` value from NODE_ENV and passes this to some plugins
              // like vite-plugin-vue
              process.env.NODE_ENV = 'production'
            },
          },
        },
      },
})

describe('application secret', () => {
  it.skipIf(!oncePerEnv)('provides the application secret only on the server', async () => {
    expect(await $fetch('/api/runtime-config/app-secret')).toEqual({ appSecret })
    expect(await $fetch<string>('/')).not.toContain(appSecret)

    const page = await createPage('/')
    try {
      const config = await page.evaluate(() => window.useNuxtApp!().$config)
      expect(config).not.toHaveProperty('appSecret')
      expect(JSON.stringify(config)).not.toContain(appSecret)
    } finally {
      await page.close()
    }
  })

  it.skipIf(!oncePerEnv || isDev).each([
    undefined, '', '123', 'true', 'null', '4848e0', '"quoted-secret"', '{"key":"secret"}',
  ])('preserves the runtime environment secret %j', async (value) => {
    try {
      await startServer({ env: { NUXT_APP_SECRET: value, NITRO_APP_SECRET: undefined } })
      expect(await $fetch('/api/runtime-config/app-secret')).toEqual({ appSecret: value ?? '' })
    } finally {
      await startServer()
    }
  })
  it.skipIf(!oncePerEnv || !isDev)('serves chrome devtools workspace settings to local requests and refuses cross-site requests', async () => {
    const local = await fetch('/.well-known/appspecific/com.chrome.devtools.json')
    expect(local.status).toBe(200)
    expect(await local.json()).toEqual({
      workspace: {
        uuid: expect.stringMatching(/^[\da-f]{8}-(?:[\da-f]{4}-){3}[\da-f]{12}$/),
        root: expect.any(String),
      },
    })

    const crossSite = await fetch('/.well-known/appspecific/com.chrome.devtools.json', {
      headers: { 'sec-fetch-site': 'cross-site' },
    })
    expect(crossSite.status).toBe(403)
  })
})

describe.skipIf(!once)('server api', () => {
  it('should serialize', async () => {
    expect(await $fetch<string>('/api/hello')).toBe('Hello API')
    expect(await $fetch('/api/hey')).toEqual({
      foo: 'bar',
      baz: 'qux',
    })
  })

  it('should preserve native global fetch and route internal `$fetch` through nitro', async () => {
    expect(await $fetch('/api/native-fetch')).toEqual({
      globalFetchPatched: false,
      internal: 'Hello API',
    })
  })

  it('should preserve states', async () => {
    expect(await $fetch('/api/counter')).toEqual({ count: 0 })
    expect(await $fetch('/api/counter')).toEqual({ count: 1 })
    expect(await $fetch('/api/counter')).toEqual({ count: 2 })
    expect(await $fetch('/api/counter')).toEqual({ count: 3 })
  })

  it('should serve a handler written against `nuxt/server`', async () => {
    const response = await fetch('/api/portable', {
      method: 'POST',
      body: JSON.stringify({ name: 'nuxt' }),
      headers: { 'content-type': 'application/json', 'cookie': 'incoming=here' },
    })

    expect(response.status).toBe(201)
    expect(response.headers.get('x-portable')).toBe('yes')
    expect(response.headers.getSetCookie()).toEqual([
      'portable=set; Path=/',
      'stale=; Max-Age=0; Path=/',
    ])
    expect(await response.json()).toMatchObject({
      name: 'nuxt',
      path: '/api/portable',
      incoming: 'here',
      publicKey: 123,
    })
  })

  it('should read the body from both `nuxt/server` and nitro in one request', async () => {
    const response = await fetch('/api/portable-body', {
      method: 'POST',
      body: JSON.stringify({ name: 'nuxt' }),
      headers: { 'content-type': 'application/json' },
    })

    expect(await response.json()).toMatchObject({
      middleware: { cloned: 'nuxt', parsed: 'nuxt' },
      handler: 'nuxt',
    })
  })

  it('should read router params, a validated query, the client IP and the app config with `nuxt/server`', async () => {
    const invalid = await fetch('/api/portable-extras/a')
    expect(invalid.status).toBe(400)

    const response = await fetch('/api/portable-extras/a%20b%2Fc?page=2', { headers: { 'x-forwarded-for': '203.0.113.1, 10.0.0.1' } })
    expect(await response.json()).toMatchObject({
      page: 2,
      appConfig: true,
      params: { id: 'a%20b%2Fc' },
      decoded: 'a b%2Fc',
      forwardedIP: '203.0.113.1',
    })
  })

  it('should answer a CORS preflight with `nuxt/server`', async () => {
    const response = await fetch('/api/portable-extras/a', {
      method: 'OPTIONS',
      headers: { 'origin': 'https://nuxt.com', 'access-control-request-method': 'PUT' },
    })
    expect(response.status).toBe(204)
    expect(response.headers.get('access-control-allow-origin')).toBe('https://nuxt.com')
    expect(response.headers.get('access-control-allow-methods')).toBe('*')
  })

  it('should map an error created with `nuxt/server` to its status', async () => {
    const response = await fetch('/api/portable?fail=yes', { method: 'POST', body: '{}', headers: { 'content-type': 'application/json' } })

    expect(response.status).toBe(418)
    expect(await response.json()).toMatchObject({ status: 418, statusText: 'Teapot', data: { fail: 'yes' } })
  })
})

describe.skipIf(!isNitropack || !once)('nitropack render hooks', () => {
  it('passes `render:html` an event that h3 v1 helpers accept', async () => {
    const res = await fetch('/', { headers: { 'x-render-event': 'yes', 'cookie': 'render-event=from-cookie' } })

    expect(res.status).toBe(200)
    expect(res.headers.get('x-node-alias')).toBeNull()
    expect(JSON.parse(res.headers.get('x-render-event')!)).toEqual({
      marker: 'yes',
      cookie: 'from-cookie',
      nodeURL: '/',
      webHeader: 'yes',
      nodeAliasThrows: true,
    })
  })

  it('forwards the platform context to `useFetch` during SSR', async () => {
    const html = await $fetch<string>('/api/nitro2/platform-render')

    expect(html).toContain('<pre id="outer">forwarded</pre>')
    expect(html).toContain('<pre id="inner">forwarded</pre>')
  })
})

describe.skipIf(!oncePerEnv)('server auto-imports', () => {
  it('should auto-import', async () => {
    const res = await $fetch('/api/auto-imports')
    expect(res).toMatchInlineSnapshot(`
      {
        "autoImported": "utils",
        "fromServerDir": "test-utils",
        "thisIs": "serverAutoImported",
      }
    `)
  })
})

describe.skipIf(!once)('server sessions', () => {
  const sessionCookie = (response: Response) => response.headers.getSetCookie().find(cookie => cookie.startsWith('nuxt-session='))?.split(';')[0]

  it('should seal, read back and clear a session cookie', async () => {
    const updated = await fetch('/api/session/update?user=daniel')
    const cookie = sessionCookie(updated)!
    expect(cookie).toMatch(/^nuxt-session=Fe26\.2\*/)

    const read = await fetch('/api/session/read', { headers: { cookie } })
    expect(await read.json()).toEqual({ user: 'daniel' })

    const cleared = await fetch('/api/session/clear', { headers: { cookie } })
    expect(cleared.headers.getSetCookie().find(c => c.startsWith('nuxt-session='))).toMatch(/^nuxt-session=;.*Max-Age=0/)

    const afterClear = await fetch('/api/session/read', { headers: { cookie: sessionCookie(cleared)! } })
    expect(await afterClear.json()).toEqual({})
  })
})

describe('renderer plugins', () => {
  it.skipIf(!oncePerEnv)('should run for a server-rendered page and send the response headers a hook sets', async () => {
    const res = await fetch('/')
    expect(res.headers.get('x-renderer-plugin')).toBe('true')
    expect((await res.text()).match(/<meta name="renderer-plugin">/g)).toHaveLength(1)
  })

  it.skipIf(!oncePerEnv)('should resolve a module registered with `addServerTemplate()`', async () => {
    expect(await $fetch<string>('/')).toContain('<meta name="server-template" content="from a server template">')
  })

  it.skipIf(!oncePerEnv)('should run for a route with an `ssr: false` route rule', async () => {
    const html = await $fetch<string>('/route-rules/spa')
    expect(html).toContain('<div id="__nuxt"></div>')
    expect(html).toContain('<meta name="renderer-plugin">')
  })

  it.skipIf(!oncePerEnv)('should run for the error page', async () => {
    const res = await fetch('/error/not-found', { headers: { accept: 'text/html' } })
    expect(res.status).toBe(404)
    expect(await res.text()).toContain('<meta name="renderer-plugin">')
  })

  it.skipIf(!oncePerEnv)('should call `render:document` once every `render:html` handler has run', async () => {
    const html = await $fetch<string>('/?render-document')
    expect(html).toContain('<meta name="render-document" content="before after user"></head>')
    expect(html).toContain('<p class="before-marker"></p><p class="after-marker"></p><p class="user-marker"></p>')
  })

  it.skipIf(!oncePerEnv)('should call `render:document` for the error page', async () => {
    const res = await fetch('/error/not-found?render-document', { headers: { accept: 'text/html' } })
    expect(res.status).toBe(404)
    expect(await res.text()).toContain('<meta name="render-document" content="before after user"></head>')
  })
})

describe('route rules', () => {
  it.skipIf(!oncePerEnv)('should enable spa mode', async () => {
    const headHtml = await $fetch<string>('/route-rules/spa')

    expect(headHtml).toContain('<div id="__nuxt"></div>')
    expect(headHtml).toContain('<meta name="description" content="Nuxt Fixture">')
    expect(headHtml).toContain('<meta charset="utf-8">')
    expect(headHtml).toContain('<meta name="viewport" content="width=1024, initial-scale=1">')
    expect(headHtml.match(/<meta name="viewport" content="width=1024, initial-scale=1">/g)).toHaveLength(1)

    const { script, attrs } = parseData(headHtml)
    expect(script.serverRendered).toEqual(false)
    expect(attrs['data-ssr']).toEqual('false')
    await expectNoClientErrors('/route-rules/spa')
  })

  it.skipIf(!once)('should allow defining route rules inline', async () => {
    const res = await fetch('/route-rules/inline')
    expect(res.status).toEqual(200)
    expect(res.headers.get('x-extend')).toEqual('added in routeRules')
  })

  it.skipIf(!once)('should apply server route rules to percent-encoded request paths', async () => {
    for (const path of ['/route-rules/%69nline', '/%72oute-rules/inline']) {
      const res = await fetch(path)
      expect(res.headers.get('x-extend'), path).toEqual('added in routeRules')
    }

    for (const path of ['/route-rules/%72edirect', '/route-rules/%72%65direct']) {
      const res = await fetch(path, { redirect: 'manual' })
      expect(res.status, path).toEqual(307)
      expect(res.headers.get('location'), path).toEqual('/')
    }

    const { script } = parseData(await $fetch<string>('/route-rules/%73pa'))
    expect(script.serverRendered).toEqual(false)

    const scripts = (await $fetch<string>('/no-%73cripts')).match(/<script[^>]*>/g) ?? []
    expect(scripts.every(tag => tag.includes('type="speculationrules"'))).toBe(true)
  })

  it.skipIf(!once)('should not apply server route rules to other casings with `sensitive` routing', async () => {
    for (const path of ['/route-rules/Redirect', '/route-rules/OLD/x', '/route-rules/Old/A/b?q=Value']) {
      const res = await fetch(path, { redirect: 'manual' })
      expect(res.status, path).not.toEqual(307)
      expect(res.headers.get('location'), path).toBeNull()
    }
    const res = await fetch('/route-rules/old/A/b?q=Value', { redirect: 'manual' })
    expect(res.status).toBe(307)
    expect(res.headers.get('location')).toBe('/new/A/b?q=Value')
  })

  it.skipIf(!once)('should only ship speculation rules with a `noScripts` route rule', async () => {
    const scripts = (await $fetch<string>('/no-scripts')).match(/<script[^>]*>/g) ?? []
    expect(scripts.some(tag => tag.includes('type="speculationrules"'))).toBe(true)
    expect(scripts.every(tag => tag.includes('type="speculationrules"'))).toBe(true)
  })

  it.skipIf(!oncePerManifest)('client-side navigation should redirect if hash included', async () => {
    const { page } = await renderPage('/')
    await page.waitForLoadState('networkidle')
    await page.getByTestId('route-rules-redirect').click()
    await vi.waitFor(() => page.url() === url('/#hello'), { timeout: 5_000 })
  })

  it.skipIf(!once).each([
    ['/route-rules/middleware', true],
    [`/route-rules/${encodeURIComponent('测试')}`, true],
    ['/route-rules/constrained/tea', true],
    ['/route-rules/constrained/other', false],
  ])('should run `appMiddleware` from route rules on %s: %s', async (path, applied) => {
    expect((await $fetch<string>(path)).includes('Hello from routeRules!')).toBe(applied)
  })

  it.skipIf(!once)('should set layout defined in routeRules config', async () => {
    const html = await $fetch<string>('/route-rules/layout')
    expect(html).toContain('Custom Layout')
    expect(html).toContain('useLayout: custom')
  })

  it.skipIf(!once)('should apply route rules to a catch-all page when the path has encoded slashes', async () => {
    for (const path of ['/catchall/route-rules/layout', '/catchall/route-rules%2Flayout', '/catchall/route-rules%2flayout', '/catchall//route-rules/layout', '/catchall/%2Froute-rules/layout']) {
      const res = await fetch(path)
      expect(res.headers.get('x-catchall-route-rules'), path).toEqual('applied')
      expect(await res.text(), path).toContain('Custom Layout')
    }
  })

  it.skipIf(!once)('should not server-render a catch-all page with `ssr: false` when the path has encoded slashes', async () => {
    for (const path of ['/catchall/client-only/page', '/catchall/client-only%2Fpage', '/catchall/client-only%2fpage', '/catchall//client-only/page', '/catchall/%2Fclient-only/page']) {
      const { script } = parseData(await $fetch<string>(path))
      expect(script.serverRendered, path).toEqual(false)
    }
  })

  it.skipIf(!oncePerEnv)('should not extract payload for `ssr: false` routes with useAsyncData (#34279)', async () => {
    const html = await $fetch<string>('/route-rules/spa-async-data')
    const { attrs } = parseData(html)
    expect(attrs['data-ssr']).toEqual('false')
    expect(attrs['data-src']).toBeUndefined()
    expect(html).not.toContain('/route-rules/spa-async-data/_payload.json')
    await expectNoClientErrors('/route-rules/spa-async-data')
  })
})

describe('pages', () => {
  it.skipIf(!oncePerBuild)('exposes the current env name at runtime', async () => {
    const expectedEnvName = isDev ? 'development' : 'production'
    const { page } = await renderPage('/env-name')
    expect(await page.getByTestId('env-name').textContent()).toBe(expectedEnvName)
    await page.close()
  })

  it.skipIf(!componentProjects)('render index', async () => {
    const html = await $fetch<string>('/')

    expect(html).toContain('Hello Nuxt 3!')
    // should inject runtime config
    expect(html).toContain('RuntimeConfig | testConfig: 123')
    expect(html).toContain('needsFallback:')
    // composables auto import
    expect(html).toContain('Composable | foo: auto imported from ~/composables/foo.ts')
    expect(html).toContain('Composable | bar: auto imported from ~/utils/useBar.ts')
    expect(html).toContain('Composable | customFetch: function')
    expect(html).toContain('Composable | template: auto imported from ~/composables/template.ts')
    expect(html).toContain('Composable | star: auto imported from ~/composables/nested/bar.ts via star export')
    // should import components
    expect(html).toContain('This is a custom component with a named export.')
    // should remove dev-only and replace with any fallback content
    expect(html).toContain(isDev ? 'Some dev-only info' : 'Some prod-only info')
    // should strip dev-only with attributes in production
    if (isDev) {
      expect(html).toContain('Dev-only with attributes')
    } else {
      expect(html).not.toContain('Dev-only with attributes')
    }
    // should render server-only components, dropping undeclared root props
    expect(html).toContain('<div> server-only component <div> server-only component child (non-server-only) </div></div>')
    // should register global components automatically
    expect(html).toContain('global component registered automatically')
    expect(html).toContain('global component via suffix')
    expect(html).toContain('This is a synchronously registered global component')

    await expectNoClientErrors('/')
  })

  it.skipIf(!componentProjects)('supports jsx', async () => {
    const html = await $fetch<string>('/jsx')

    expect(html).toContain('TSX component')
    expect(html).toContain('<custom-component>custom</custom-component>')
    expect(html).toContain('Sugar Counter 12 x 2 = 24')
  })

  it.skipIf(!oncePerBuild)('renders a page importing from `shared/` with a relative path', async () => {
    const html = await $fetch<string>('/shared-relative-import')
    expect(html).toContain('imported relatively from shared/')
  })

  it.skipIf(!once)('respects aliases in page metadata', async () => {
    const html = await $fetch<string>('/some-alias')
    expect(html).toContain('Hello Nuxt 3!')
  })

  it.skipIf(!once)('respects redirects in page metadata', async () => {
    const { headers } = await fetch('/redirect', { redirect: 'manual' })
    expect(headers.get('location')).toEqual('/')
  })

  // https://github.com/nuxt/nuxt/issues/28174
  // https://github.com/nuxt/nuxt/issues/28966
  it.skipIf(!oncePerEnv)('respects `navigateTo` called from a plugin during SPA boot', async () => {
    const { page, pageErrors } = await renderPage('')
    await page.goto(url('/spa-plugin-redirect/login'))
    await page.waitForFunction(() => window.useNuxtApp?.()._route.fullPath === '/spa-plugin-redirect/protected')
    expect(await page.getByTestId('spa-plugin-redirect-page').textContent()).toContain('protected')
    expect(pageErrors).toEqual([])
    await page.close()
  })

  it.skipIf(!once)('includes page metadata from pages added in pages:extend hook', async () => {
    const res = await fetch('/page-extend')
    expect(res.headers.get('x-extend')).toEqual('added in pages:extend')
  })

  it.skipIf(!once)('preserves page metadata added in pages:extend hook', async () => {
    const html = await $fetch<string>('/some-custom-path')
    // Normalise arrow function whitespace (esbuild with es2024 target strips spaces around =>)
    expect(html.match(/<pre>([^<]*)<\/pre>/)?.[1]?.trim().replace(/&quot;/g, '"').replace(/&gt;/g, '>').replace(/\(\)\s*=>\s*/g, '() => ')).toMatchInlineSnapshot(`
      "{
        "name": "some-custom-name",
        "path": "/some-custom-path",
        "validate": "() => true",
        "middleware": [
          "() => true"
        ],
        "otherValue": "{\\"foo\\":\\"bar\\"}"
      }"
    `)
  })

  it.skipIf(!oncePerEnv)('validates routes', async () => {
    const { status, headers } = await fetch('/catchall/forbidden')
    expect(status).toEqual(404)
    expect(headers.get('Set-Cookie')).toBe('set-in-plugin=true; Path=/')

    const { page } = await renderPage('/navigate-to-forbidden')

    await page.getByText('should throw a 404 error').click()
    expect(await page.getByRole('heading').textContent()).toMatchInlineSnapshot('"Page Not Found: /catchall/forbidden"')
    expect(await page.getByTestId('path').textContent()).toMatchInlineSnapshot('" Path: /catchall/forbidden"')
    expect(new URL(page.url()).pathname).toBe('/catchall/forbidden')

    await page.goBack()
    await page.waitForFunction(() => window.useNuxtApp?.()._route.fullPath === '/navigate-to-forbidden')
    expect(new URL(page.url()).pathname).toBe('/navigate-to-forbidden')

    await gotoPath(page, '/navigate-to-forbidden')
    await page.getByText('should be caught by catchall').click()
    expect(await page.getByRole('heading').textContent()).toMatchInlineSnapshot('"[...slug].vue"')

    await page.close()
  })

  it.skipIf(!oncePerEnv)('updates the URL after a fatal middleware error on client navigation (#19954)', async () => {
    const { page } = await renderPage('/navigate-to-middleware-error')
    await page.getByText('trigger middleware error').click()
    await page.waitForSelector('h1')
    expect(new URL(page.url()).pathname).toBe('/middleware-error')
    await page.goBack()
    expect(new URL(page.url()).pathname).toBe('/navigate-to-middleware-error')
    await page.close()
  })

  it.skipIf(!oncePerEnv)('validates routes with custom statusCode and statusMessage', async () => {
    const res = await fetch('/validate-custom-error', { headers: { accept: 'text/html' } })
    const serverText = await res.text()

    expect(res.status).toEqual(401)
    expect(serverText).toContain('Custom error message')
    expect(serverText).toContain('This is the error page')
    expect(serverText).not.toContain('You should not see this')

    const { page } = await renderPage('/navigate-to-validate-custom-error')
    await page.getByText('should throw a 401 error with custom message').click()
    await page.waitForSelector('h1')

    const clientText = await page.innerText('body')
    expect(clientText).toContain('Custom error message')
    expect(clientText).toContain('This is the error page')
    expect(clientText).not.toContain('You should not see this')

    await page.close()
  })

  it.runIf(isDev && oncePerEnv)('returns 500 when there is an infinite redirect', async () => {
    const { status } = await fetch('/catchall/redirect-infinite', { redirect: 'manual' })
    expect(status).toEqual(500)
  })

  it.skipIf(!once)('render catchall page', async () => {
    const res = await fetch('/catchall/not-found')
    expect(res.status).toEqual(200)

    const html = await res.text()

    expect(html).toContain('[...slug].vue')
    expect(html).toContain('catchall at not-found')

    // Middleware still runs after validation: https://github.com/nuxt/nuxt/issues/15650
    expect(html).toContain('Middleware ran: true')

    await expectNoClientErrors('/catchall/not-found')
  })

  it.skipIf(!oncePerEnv)('should render correctly when loaded on a different path', async () => {
    const { page, pageErrors } = await renderPage()
    await page.goto(url('/proxy'))
    await page.waitForFunction(() => window.useNuxtApp?.() && !window.useNuxtApp?.().isHydrating)

    expect(await page.innerText('body')).toContain('Composable | foo: auto imported from ~/composables/foo.ts')
    expect(pageErrors).toEqual([])

    await page.close()
  })

  it.skipIf(!once).each([
    ['/?test=true', ['Path: /?test=true']],
    ['/nested/one/two', ['nested/[foo]/[bar].vue', 'foo: one', 'bar: two']],
    ['/nested/foobar', ['nested/[foo]/index.vue', 'foo: foobar']],
    ['/nested/foobar/user-admin', ['nested/[foo]/user-[group].vue', 'foo: foobar', 'group: admin']],
    ['/parent', ['parent/index']],
    ['/another-parent', ['another-parent/index']],
  ])('renders and hydrates %s', async (path, contents) => {
    const html = await $fetch<string>(path)
    for (const content of contents) {
      expect(html).toContain(content)
    }
    await expectNoClientErrors(path)
  })

  it.skipIf(!componentProjects)('/client-server', async () => {
    const { page, pageErrors, consoleLogs } = await renderPage('/client-server')
    expect(pageErrors).toEqual([])
    expect(consoleLogs.filter(log => log.type === 'error' || log.type === 'warning')).toEqual([])
    const bodyHTML = await page.innerHTML('body')
    expect(await page.locator('.placeholder-to-ensure-no-override').all()).toHaveLength(5)
    expect(await page.locator('.server').all()).toHaveLength(0)
    expect(await page.locator('.client-fragment-server.client').all()).toHaveLength(2)
    expect(await page.locator('.client-fragment-server-fragment.client').all()).toHaveLength(2)
    expect(await page.locator('.client-server.client').all()).toHaveLength(1)
    expect(await page.locator('.client-server-fragment.client').all()).toHaveLength(1)

    expect(bodyHTML).not.toContain('hello')
    expect(bodyHTML).toContain('world')
    await page.close()
  })

  it.skipIf(!componentProjects)('/client-only-components', async () => {
    const html = await $fetch<string>('/client-only-components')
    expect(html).toContain('<div>Fallback</div>')
    // ensure components are not rendered server-side
    expect(html).not.toContain('Should not be server rendered')

    const { page, pageErrors } = await renderPage('/client-only-components')

    const hiddenSelectors = [
      '.string-stateful-should-be-hidden',
      '.client-script-should-be-hidden',
      '.string-stateful-script-should-be-hidden',
      '.no-state-hidden',
    ]
    const visibleSelectors = [
      '.string-stateful',
      '.string-stateful-script',
      '.client-only-script',
      '.client-only-script-setup',
      '.no-state',
    ]

    // ensure directives are correctly applied
    await Promise.all(hiddenSelectors.map(selector => page.locator(selector).isHidden()))
      .then(results => results.forEach(isHidden => expect(isHidden).toBeTruthy()))
    // ensure hidden components are still rendered
    await Promise.all(hiddenSelectors.map(selector => page.locator(selector).innerHTML()))
      .then(results => results.forEach(innerHTML => expect(innerHTML).not.toBe('')))

    // ensure single root node components are rendered once on client (should not be empty)
    await Promise.all(visibleSelectors.map(selector => page.locator(selector).innerHTML()))
      .then(results => results.forEach(innerHTML => expect(innerHTML).not.toBe('')))

    // issue #20061
    expect(await page.$eval('.client-only-script-setup', e => getComputedStyle(e).backgroundColor)).toBe('rgb(255, 0, 0)')

    // ensure multi-root-node is correctly rendered
    expect(await page.locator('.multi-root-node-count').innerHTML()).toContain('0')
    expect(await page.locator('.multi-root-node-button').innerHTML()).toContain('add 1 to count')
    expect(await page.locator('.multi-root-node-script-count').innerHTML()).toContain('0')
    expect(await page.locator('.multi-root-node-script-button').innerHTML()).toContain('add 1 to count')

    const waitForConsoleLog = page.waitForEvent('console', consoleLog => consoleLog.text() === 'has $el')

    // ensure directives are reactive
    await page.locator('button#show-all').click()
    await Promise.all(hiddenSelectors.map(selector => page.locator(selector).isVisible()))
      .then(results => results.forEach(isVisible => expect(isVisible).toBeTruthy()))

    await waitForConsoleLog
    expect(pageErrors).toEqual([])
    await page.close()
    // don't expect any errors or warning on client-side navigation
    const { page: page2, consoleLogs: consoleLogs2 } = await renderPage('/')
    await page2.locator('#to-client-only-components').click()
    await page2.waitForFunction(path => window.useNuxtApp?.()._route.fullPath === path, '/client-only-components')
    expect(consoleLogs2.some(log => log.type === 'error' || log.type === 'warning')).toBeFalsy()
    await page2.close()
  })

  it.skipIf(!oncePerEnv)('/wrapper-expose/layout', async () => {
    const { page, consoleLogs, pageErrors } = await renderPage('/wrapper-expose/layout')
    await page.locator('.log-foo').first().click()
    expect(pageErrors.at(-1)?.toString() || consoleLogs.at(-1)!.text).toContain('.logFoo is not a function')
    await page.locator('.log-hello').first().click()
    expect(consoleLogs.at(-1)!.text).toContain('world')
    await page.locator('.add-count').first().click()
    expect(await page.locator('.count').first().innerText()).toContain('1')

    // change layout
    await page.locator('.swap-layout').click()
    await page.waitForFunction(() => document.querySelector('.count')?.innerHTML.includes('0'))
    await page.locator('.log-foo').first().click()
    expect(consoleLogs.at(-1)!.text).toContain('bar')
    await page.locator('.log-hello').first().click()
    expect(pageErrors.at(-1)?.toString() || consoleLogs.at(-1)!.text).toContain('.logHello is not a function')
    await page.locator('.add-count').first().click()
    await page.waitForFunction(() => document.querySelector('.count')?.innerHTML.includes('1'))
    // change layout
    await page.locator('.swap-layout').click()
    await page.waitForFunction(() => document.querySelector('.count')?.innerHTML.includes('0'))
    await page.close()
  })

  it.skipIf(!componentProjects)('/client-only-explicit-import', async () => {
    const html = await $fetch<string>('/client-only-explicit-import')

    expect(html).not.toContain('client only script')
    await expectNoClientErrors('/client-only-explicit-import')
  })

  it.skipIf(!oncePerEnv)('/wrapper-expose/page', async () => {
    const { page, pageErrors, consoleLogs } = await renderPage('/wrapper-expose/page')
    await page.locator('#log-foo').click()
    expect(consoleLogs.at(-1)?.text).toBe('bar')
    // change page
    await page.locator('#to-hello').click()
    await page.locator('#to-foo').waitFor()
    await page.locator('#log-foo').click()
    expect(pageErrors.at(-1)?.toString() || consoleLogs.at(-1)!.text).toContain('.foo is not a function')
    await page.locator('#log-hello').click()
    expect(consoleLogs.at(-1)?.text).toBe('world')
    await page.close()
  })

  it.skipIf(!once)('/legacy-async-data-fail', async () => {
    const response = await fetch('/legacy-async-data-fail').then(r => r.text())
    expect(response).not.toContain('don\'t look at this')
    expect(response).toContain('This is the error page')
    expect(response).not.toContain('OH NNNNNNOOOOOOOOOOO')
  })

  it.skipIf(!oncePerEnv)('client only page', async () => {
    const response = await fetch('/client-only-page').then(r => r.text())
    expect(response).not.toContain('"hasAccessToWindow": true')
    expect(response).not.toContain('"isServer": false')

    const clientState = JSON.stringify({ hasAccessToWindow: true, isServer: false }, null, 2)
    const errorsAndWarnings = (logs: Array<{ type: string, text: string }>) => logs.filter(log => log.type === 'error' || log.type === 'warning')

    const { page: clientInitialPage, consoleLogs: clientLogs } = await renderPage('/client-only-page')
    expect(await clientInitialPage.locator('#state').textContent()).toBe(clientState)
    expect(await clientInitialPage.locator('#server-rendered').textContent()).toBe('false')

    await clientInitialPage.click('a')
    await clientInitialPage.waitForFunction(() => window.useNuxtApp?.()._route.fullPath === '/client-only-page/normal')
    expect(await clientInitialPage.locator('#server-rendered').textContent()).toBe('false')
    expect(errorsAndWarnings(clientLogs)).toEqual([])
    await clientInitialPage.close()

    const { page: normalInitialPage, consoleLogs: normalLogs } = await renderPage('/client-only-page/normal')
    expect(await normalInitialPage.locator('#server-rendered').textContent()).toBe('true')

    await normalInitialPage.click('a')
    await normalInitialPage.waitForFunction(() => window.useNuxtApp?.()._route.fullPath === '/client-only-page')
    expect(await normalInitialPage.locator('#state').textContent()).toBe(clientState)
    expect(errorsAndWarnings(normalLogs)).toEqual([])
    await normalInitialPage.close()
  })

  it.skipIf(!once)('groups routes', async () => {
    for (const targetRoute of ['/group-page', '/nested-group/group-page', '/nested-group', '/nested-group/more-nested/group-page']) {
      const { status } = await fetch(targetRoute)
      expect(status, targetRoute).toBe(200)
    }
  })

  it.skipIf(!once)('prerenders pages hinted with a route rule', async () => {
    expect(await $fetch('/prerender/test')).toContain('should be prerendered: true')
    expect(await $fetch('/prerender/ç')).toContain('should be prerendered: true')
  })

  it.skipIf(!oncePerEnv)('sets import.meta.prerender in app code only while prerendering', async () => {
    expect(await $fetch<string>('/prerender/test')).toContain(`should be prerendered: ${isBuilt}`)
    expect(await $fetch<string>('/import-meta-prerender')).toContain('prerender flag: false')
  })

  it.skipIf(!oncePerEnv || isDev)('substitutes the server compile-time constants in the prerenderer', async () => {
    const html = await $fetch<string>('/prerender/import-meta-test')
    expect(html).toContain('server test flag: true')
  })

  it.skipIf(!once)('renders pages with special characters in route', async () => {
    expect(await $fetch('/non-ascii/ç')).toContain('Extended layout from foo')
    expect(await $fetch('/random/日本語')).toContain('Japanese random route')
    expect(await $fetch<string>('/non-ascii/a&b')).toContain('sub-delimiter page: a&amp;b')
    expect(await $fetch<string>('/non-ascii/a+b')).toContain('sub-delimiter page: a+b')
  })

  it.skipIf(!oncePerEnv)('navigates to pages with sub-delimiters in route', async () => {
    const { page } = await renderPage('/non-ascii/navigate')

    for (const [id, path, content] of [
      ['#navigate-ampersand', '/non-ascii/a&b', 'sub-delimiter page: a&b'],
      ['#navigate-plus', '/non-ascii/a+b', 'sub-delimiter page: a+b'],
    ] as const) {
      await page.locator(id).click()
      await page.waitForFunction(p => window.useNuxtApp?.()._route.path === p, path)
      expect(await page.evaluate(() => window.useNuxtApp?.()._route.matched.length)).toBe(1)
      expect(await page.evaluate(() => window.location.pathname)).toBe(path)
      expect(await page.innerText('body')).toContain(content)
      await page.goBack()
      await page.waitForFunction(() => window.useNuxtApp?.()._route.path === '/non-ascii/navigate')
    }

    await page.close()
  })

  // https://github.com/nuxt/nuxt/issues/33871
  it.skipIf(!once).each(['loop-self', 'loop-bare-fetch'])('prerenders pages whose middleware fetches their own URL (%s)', async (page) => {
    expect(await $fetch<string>(`/prerender/${page}`)).toContain(`${page} ok`)
  })

  it.skipIf(!once)('prerenders parallel pages whose middleware shares a useFetch key against an unhandled URL', async () => {
    const [a, b] = await Promise.all([
      $fetch<string>('/prerender/loop-shared-a'),
      $fetch<string>('/prerender/loop-shared-b'),
    ])
    expect(a).toContain('loop-shared-a ok')
    expect(b).toContain('loop-shared-b ok')
  })

  it.skipIf(!oncePerManifest)('reactive query params in prerendered pages', async () => {
    const { page } = await renderPage('/prerender/query-reactivity?active=true')

    expect(await page.innerText('div')).toContain('true')
    await page.waitForFunction(() => window.useNuxtApp?.()._route.query.active === 'true')
    expect(await page.evaluate(() => window.useNuxtApp?.()._route.query.active)).toBe('true')
    expect(await page.$eval('div', e => getComputedStyle(e).color)).toBe('rgb(255, 0, 0)')

    expect(await page.innerText('#mounted-query')).toBe('true')

    await page.close()
  })

  it.skipIf(!oncePerManifest).each([
    ['/prerender/query-reactivity'],
    ['/prerender/%C3%A7'],
  ])('does not rewrite the URL when hydrating prerendered %s requested with a trailing slash', async (path) => {
    const page = await createPage()
    await page.addInitScript(() => {
      const paths: string[] = []
      Object.assign(window, { __historyPaths: paths })
      const replaceState = history.replaceState.bind(history)
      history.replaceState = (...args: Parameters<History['replaceState']>) => {
        const result = replaceState(...args)
        paths.push(window.location.pathname)
        return result
      }
    })

    await page.goto(url(path + '/'))
    await page.waitForFunction(() => window.useNuxtApp?.() && !window.useNuxtApp!().isHydrating)

    const paths = await page.evaluate(() => (window as unknown as { __historyPaths: string[] }).__historyPaths)
    expect(paths).not.toContain(path)
    expect(new URL(page.url()).pathname).toBe(path + '/')

    await page.close()
  })

  it.skipIf(!oncePerManifest).each([
    '/prerender/route-hash#section',
    '/prerender/route-hash?active=true#section',
  ])('keeps the URL and the anchor when hydrating prerendered %s', async (path) => {
    const page = await createPage()
    const errors: string[] = []
    page.on('console', (message) => {
      if (message.type() === 'error') {
        errors.push(message.text())
      }
    })
    page.on('pageerror', err => errors.push(err.message))
    try {
      await page.addInitScript(() => {
        const urls: string[] = []
        const scrollCalls: Array<{ top?: number, behavior?: ScrollBehavior }> = []
        Object.assign(window, { __historyUrls: urls, __scrollCalls: scrollCalls })
        const replaceState = history.replaceState.bind(history)
        history.replaceState = (...args: Parameters<History['replaceState']>) => {
          const result = replaceState(...args)
          urls.push(window.location.pathname + window.location.search + window.location.hash)
          return result
        }
        const scrollTo = window.scrollTo.bind(window)
        window.scrollTo = ((...args: [ScrollToOptions] | [number, number]) => {
          scrollCalls.push(typeof args[0] === 'number' ? { top: args[1] } : { top: args[0]?.top, behavior: args[0]?.behavior })
          return scrollTo(...args as [ScrollToOptions])
        }) as typeof window.scrollTo
      })

      await page.goto(url(path))
      await page.waitForFunction(p => window.useNuxtApp?.() && !window.useNuxtApp!().isHydrating && window.useNuxtApp!()._route.fullPath === p, path)
      await expect.poll(() => page.evaluate(() => {
        const scrollCalls = (window as unknown as { __scrollCalls: Array<{ top?: number, behavior?: ScrollBehavior }> }).__scrollCalls
        const top = document.getElementById('section')!.getBoundingClientRect().top
        return Math.abs(top) < 1 && scrollCalls.length > 0
      })).toBe(true)

      const state = await page.evaluate(() => {
        const win = window as unknown as {
          __historyUrls: string[]
          __scrollCalls: Array<{ top?: number, behavior?: ScrollBehavior }>
        }
        const section = document.getElementById('section')
        const layoutHash = document.getElementById('layout-hash')
        return {
          prerendered: !!window.useNuxtApp!().payload.prerenderedAt,
          historyUrls: win.__historyUrls,
          scrollCalls: win.__scrollCalls,
          sectionClass: section?.getAttribute('class'),
          layoutHashClass: layoutHash?.getAttribute('class'),
          layoutHashText: layoutHash?.textContent?.trim(),
        }
      })

      expect(errors).toEqual([])
      expect(state.prerendered).toBe(true)
      expect(state.historyUrls.filter(visited => visited !== path)).toEqual([])
      expect(state.scrollCalls).toEqual([{ top: expect.any(Number), behavior: 'instant' }])
      expect(state.scrollCalls[0]!.top).toBeGreaterThan(0)
      expect(state.sectionClass).toBe('active')
      expect(state.layoutHashClass).toBe('with-hash')
      expect(state.layoutHashText).toBe('#section')
    } finally {
      await page.close()
    }
  })

  it.skipIf(!oncePerManifest)('keeps a `scrollBehavior` set during setup when restoring the deferred route', async () => {
    const { page } = await renderPage('/prerender/custom-scroll-behavior?foo=bar')

    await page.waitForFunction(() => window.useNuxtApp?.()._route.query.foo === 'bar' && !window.useNuxtApp!().isHydrating)
    // the restore navigation settles after the route is assigned
    await page.waitForTimeout(100)
    const isCustom = await page.evaluate(() => {
      const { $router } = window.useNuxtApp!() as unknown as { $router: { options: { scrollBehavior?: () => unknown } } }
      return $router.options.scrollBehavior?.() === false
    })
    expect(isCustom).toBe(true)

    await page.close()
  })

  it.skipIf(!oncePerManifest)('awaited useAsyncData resolves with data when a catch-all remounts during the deferred route restore', async () => {
    const { page, pageErrors, consoleLogs } = await renderPage('/prerender/catchall/a/b/?test=true')

    await page.waitForFunction(() => window.useNuxtApp?.() && !window.useNuxtApp!().isHydrating)
    await expect.poll(() => page.innerText('#catchall-async-data')).toBe('/prerender/catchall/a/b/')

    const states = await page.evaluate(() => (window as unknown as { __asyncDataStates: Array<{ path: string, status: string, hasData: boolean }> }).__asyncDataStates)
    expect(states.length).toBeGreaterThan(0)
    for (const state of states) {
      expect.soft(state).toMatchObject({ status: 'success', hasData: true })
    }

    expect(pageErrors).toEqual([])
    expect(consoleLogs.filter(l => l.type === 'error')).toEqual([])

    await page.close()
  })

  it.skipIf(!oncePerManifest).each([
    ['/prerender/set-page-layout'],
    ['/prerender/set-page-layout?foo=bar'],
  ])('hydrates the layout set by middleware on prerendered %s', async (path) => {
    const page = await createPage()
    await page.addInitScript(() => {
      // capture the server-rendered nodes before the app hydrates
      document.addEventListener('readystatechange', () => {
        if (document.readyState === 'interactive') {
          Object.assign(window, {
            __ssrNodes: [document.querySelector('.count'), document.querySelector('#set-page-layout')],
          })
        }
      })
    })

    await page.goto(url(path))
    await page.waitForFunction(() => window.useNuxtApp?.() && !window.useNuxtApp!().isHydrating)

    const reused = await page.evaluate(() => {
      const [layout, page] = (window as unknown as { __ssrNodes: Element[] }).__ssrNodes
      return [!!layout && layout === document.querySelector('.count'), !!page && page === document.querySelector('#set-page-layout')]
    })
    expect(reused).toEqual([true, true])

    await page.close()
  })

  it.skipIf(!oncePerManifest)('refetches on watch rather than replaying extracted payload data', async () => {
    const { page } = await renderPage('/prerender/test')

    await page.evaluate(() => (window.useNuxtApp!() as unknown as { $router: { push: (to: string) => void } }).$router.push('/prerender/watch-cache'))
    await page.waitForFunction(() => document.querySelector('#value')?.textContent?.trim() === 'n=0')

    await page.click('#bump')
    await page.waitForFunction(() => document.querySelector('#value')?.textContent?.trim() !== 'n=0', undefined, { timeout: 5000 })
    expect((await page.innerText('#value')).trim()).toBe('n=1')

    await page.close()
  })

  it.skipIf(!oncePerManifest)('enables preview mode on prerendered pages', async () => {
    const { page } = await renderPage('/prerender/preview-mode?preview=true&token=hehe')

    await page.waitForFunction(() => document.querySelector('#preview-enabled')?.textContent === 'true')
    expect(await page.innerText('#preview-token')).toBe('hehe')

    await page.close()
  })
})

describe.skipIf(!once)('nuxt composables', () => {
  it('forwards request headers from `useFetch` to relative urls only', async () => {
    const html = await $fetch<string>('/forwarded-headers', {
      headers: {
        cookie: 'session=alice',
        authorization: 'Bearer alice-token',
      },
    })

    const [forwarded, absolute] = [...html.matchAll(/<pre id="(?:forwarded|absolute)">([^<]*)<\/pre>/g)].map(m => JSON.parse(m[1]!.replaceAll('&quot;', '"')))

    expect(forwarded).toMatchObject({ cookie: 'session=alice', authorization: 'Bearer alice-token' })
    // `accept` is not replayed, so the subrequest is free to negotiate its own response type
    expect(forwarded.accept).not.toBe('text/html')
    expect(absolute).toMatchObject({ cookie: null, authorization: null })
  })

  it('does not forward the range header from `useFetch` to relative urls', async () => {
    const html = await $fetch<string>('/forwarded-headers', {
      headers: {
        cookie: 'session=alice',
        range: 'bytes=0-10',
      },
    })

    const forwarded = JSON.parse(html.match(/<pre id="forwarded">([^<]*)<\/pre>/)![1]!.replaceAll('&quot;', '"'))

    expect(forwarded).toMatchObject({ cookie: 'session=alice', range: null })
  })

  it('has useRequestURL()', async () => {
    const html = await $fetch<string>('/url')
    expect(html).toContain('path: /url')
  })
  it('sets cookies correctly', async () => {
    const res = await fetch('/cookies', {
      headers: {
        cookie: Object.entries({
          'browser-accessed-but-not-used': 'provided-by-browser',
          'browser-accessed-with-default-value': 'provided-by-browser',
          'browser-set': 'provided-by-browser',
          'browser-set-to-null': 'provided-by-browser',
          'browser-set-to-null-with-default': 'provided-by-browser',
        }).map(([key, value]) => `${key}=${value}`).join('; '),
      },
    })
    const cookies = res.headers.get('set-cookie')
    expect(cookies).toMatchInlineSnapshot('"set-in-plugin=true; Path=/, accessed-with-default-value=default; Path=/, set=set; Path=/, browser-set=set; Path=/, browser-set-to-null=; Max-Age=0; Path=/, browser-set-to-null-with-default=; Max-Age=0; Path=/, browser-object-default=%7B%22foo%22%3A%22bar%22%7D; Path=/, theCookie=show; Path=/"')
  })
  it('reads cookies written earlier in the same request on the server', async () => {
    const res = await fetch('/cookies-read-after-write')
    const html = await res.text()
    expect(html).toContain('<div id="from-plugin">true</div>')
    expect(html).toContain('<div id="written">written</div>')
    expect(html).toContain('<div id="from-default">from-default</div>')
    expect(html).toContain('<div id="deleted">empty</div>')
    expect(html).toContain('<div id="after-readonly">empty</div>')
    expect(html).toContain('<div id="from-h3">h3-value</div>')
    expect(html).toContain('<div id="h3-then-deleted">empty</div>')

    const setCookies = res.headers.getSetCookie()
    expect(setCookies.filter(c => c.startsWith('set-via-h3-then-deleted='))).toEqual([
      expect.stringContaining('set-via-h3-then-deleted=; Max-Age=0'),
    ])
  })

  it('reads and writes cookies with `$cookie` on the server', async () => {
    const res = await fetch('/cookie-util', {
      headers: { cookie: 'util-incoming=from-browser; util-incoming-json=%7B%22a%22%3A1%7D' },
    })
    const html = await res.text()
    const results = JSON.parse(html.match(/<pre id="results">(.*?)<\/pre>/s)![1]!.replace(/&quot;/g, '"'))

    expect(results).toEqual({
      incoming: 'from-browser',
      incomingJson: '{"a":1}',
      incomingParsedJson: { a: 1 },
      hasIncoming: true,
      hasMissing: false,
      missingDefault: 'fallback',
      readAfterSet: 'a b',
      useCookieAfterSet: 'a b',
      hasAfterRemove: false,
      useCookieAfterRemove: 'empty',
      prefixedRaw: 'x-hi',
      prefixedRead: 'hi',
      prefixedRef: 'hi',
      hasAfterExpired: false,
      getAfterExpired: 'empty',
      allKeys: ['util-incoming-json', 'util-prefixed', 'util-prefixed-ref', 'util-set', 'util-set-after-ref', 'util-set-twice'],
    })

    const setCookies = res.headers.getSetCookie().filter(c => c.startsWith('util-')).sort()
    expect(setCookies).toEqual([
      'util-expired=gone; Max-Age=0; Path=/',
      'util-incoming=; Max-Age=0; Path=/',
      'util-prefixed-ref=x-from-ref; Path=/scoped',
      'util-prefixed=x-hi; Path=/scoped',
      'util-set-after-ref=from-util; Path=/',
      'util-set-twice=second; Path=/',
      'util-set=a%20b; Max-Age=60; Path=/',
    ])
  })

  it('does not write a readonly cookie with a default value, on server or client', async () => {
    const res = await fetch('/cookies')
    expect(res.headers.get('set-cookie')).not.toContain('readonly-with-default')

    const { page } = await renderPage('/cookies')
    expect(await page.evaluate(() => document.cookie)).not.toContain('readonly-with-default')
    await page.close()
  })

  it('updates cookies when they are changed', async () => {
    const { page } = await renderPage('/cookies')
    async function extractCookie () {
      const cookie = await page.evaluate(() => document.cookie)
      const raw = cookie.match(/browser-object-default=([^;]*)/)![1] ?? 'null'
      return JSON.parse(decodeURIComponent(raw))
    }
    expect(await extractCookie()).toEqual({ foo: 'bar' })
    await page.getByText('Change cookie').click()
    expect(await extractCookie()).toEqual({ foo: 'baz' })
    let text = await page.innerText('pre')
    expect(text).toContain('baz')
    await page.getByText('Change cookie').click()
    expect(await extractCookie()).toEqual({ foo: 'bar' })
    await page.evaluate(() => { document.cookie = `browser-object-default=${encodeURIComponent('{"foo":"foobar"}')}` })
    await page.getByText('Refresh cookie').click()
    text = await page.innerText('pre')
    expect(text).toContain('foobar')
    await page.close()
  })

  it('sets cookies in composable to null in all components', async () => {
    const { page } = await renderPage('/cookies')
    const parentBannerText = await page.locator('#parent-banner').textContent()
    expect(parentBannerText).toContain('parent banner')

    const childBannerText = await page.locator('#child-banner').innerText()
    expect(childBannerText).toContain('child banner')

    // Clear the composable cookie
    await page.getByText('Toggle cookie banner').click()
    await page.evaluate(() => new Promise(resolve => setTimeout(resolve, 10)))

    const parentBannerAfterToggle = await page.locator('#parent-banner').isVisible()
    expect(parentBannerAfterToggle).toBe(false)

    const childBannerAfterToggle = await page.locator('#child-banner').isVisible()
    expect(childBannerAfterToggle).toBe(false)
    await page.close()
  })

  it('re-sets cookie on SSR when refresh is true and value is explicitly written', async () => {
    const res = await fetch('/cookies-refresh', {
      headers: {
        cookie: 'refresh-with-write=existing; refresh-without-write=existing; no-refresh-with-write=existing',
      },
    })
    const cookies = res.headers.get('set-cookie') ?? ''

    expect(cookies).toContain('refresh-with-write=existing')
    expect(cookies).not.toContain('refresh-without-write')
    expect(cookies).not.toContain('no-refresh-with-write')
  })
})

describe.skipIf(!oncePerBuild)('onPrehydrate', () => {
  it('injects each callback once, scoped to the elements that registered it', async () => {
    const html = await $fetch<string>('/composables/on-prehydrate')
    const { id1, id2 } = html.match(/<div[^>]* data-prehydrate-id=":(?<id1>[^:]+)::(?<id2>[^:]+):"> onPrehydrate testing <\/div>/)?.groups || {}
    expect(id1).toBeTruthy()
    const matches = [
      html.match(/<script[^>]*>\(\(\)=>\{console.log\(window\)\}\)\(\)<\/script>/),
      html.match(new RegExp(`<script[^>]*>document.querySelectorAll\\('\\[data-prehydrate-id\\*=":${id1}:"]'\\).forEach\\(e=>{console.log\\(e.outerHTML\\)}\\)</script>`, 'i')),
      html.match(new RegExp(`<script[^>]*>document.querySelectorAll\\('\\[data-prehydrate-id\\*=":${id2}:"]'\\).forEach\\(e=>{console.log\\(\`other\`,e.outerHTML\\)}\\)</script>`, 'i')),
    ]

    expect(matches.every(s => s?.length === 1)).toBeTruthy()

    await expectNoClientErrors('/composables/on-prehydrate')
  })

  it.skipIf(isWebpack)('replaces browser globals in server code without affecting onPrehydrate callbacks', async () => {
    const html = await $fetch<string>('/composables/server-globals')
    expect(html).toContain('<div id="server-globals">undefined,undefined,undefined,undefined,undefined,undefined</div>')
    expect(html).toContain('<script>(()=>{document.documentElement.dataset.prehydrate=typeof document})()</script>')

    const { page, pageErrors } = await renderPage('/composables/server-globals')
    expect(pageErrors).toEqual([])
    expect(await page.evaluate(() => document.documentElement.dataset.prehydrate)).toBe('object')
    await page.close()
  })
})

describe.skipIf(!once)('rich payloads', () => {
  it('correctly serializes and revivifies complex types', async () => {
    const html = await $fetch<string>('/json-payload')
    const { page, pageErrors, consoleLogs } = await renderPage('/json-payload')
    const text = await page.innerText('body')
    await page.close()
    for (const test of [
      'Date: true',
      'BigInt: true',
      'RegExp: true',
      'Error: true',
      'Shallow reactive: true',
      'Shallow ref: true',
      'Undefined ref: true',
      'BigInt ref: true',
      'Reactive: true',
      'Ref: true',
      'Recursive objects: true',
      'Cyclic objects: true',
    ]) {
      expect(html).toContain(test)
      expect(text).toContain(test)
    }
    expect(pageErrors).toEqual([])
    expect(consoleLogs.filter(log => log.type === 'error')).toEqual([])
  })
})

describe('nuxt links', () => {
  async function ssrStaticLinks (path: string) {
    const html = await $fetch<string>(path)
    const scopeIds: string[] = []
    return html.match(/<div id="ssr-static-links"[^>]*>(.*?)<\/div>/s)![1]!
      .replace(/data-v-([\da-f]+)/g, (_, id) => `data-v-${scopeIds.includes(id) ? scopeIds.indexOf(id) : scopeIds.push(id) - 1}`)
      .replace(/<a /g, '\n<a ')
      .trim()
  }

  it.skipIf(!componentProjects)('renders static anchors on the server', async () => {
    expect(await ssrStaticLinks('/nuxt-link/ssr-static')).toMatchInlineSnapshot(`
      "<a aria-current="page" href="/nuxt-link/ssr-static" class="foo-active-class bar-exact-active-class" data-v-0>self</a>
      <a aria-current="page" href="/nuxt-link/ssr-static/" class="foo-active-class bar-exact-active-class" data-v-0>self-slash</a>
      <a href="/nuxt-link/ssr-static/abc" data-v-0>child</a>
      <a href="/Nuxt-Link/ssr-static" data-v-0>self-case</a>
      <a href="/" data-v-0>root</a>
      <a aria-current="page" href="/nuxt-link/ssr-static" class="foo-active-class bar-exact-active-class" data-v-0>object</a>
      <a aria-current="page" href="/nuxt-link/ssr-static?x=1" class="foo-active-class bar-exact-active-class" data-v-0>query</a>
      <a href="/nuxt-link/a%20b" data-v-0>encoded</a>
      <a href="/nuxt-link/ssr-static/abc" class="foo" style="color:red;" data-v-0>class-style</a>
      <a href="/nuxt-link/ssr-static/abc" rel="no&quot;follow" data-v-0>attrs</a>
      <a href="/nuxt-link/ssr-static/a&quot;b" data-v-0>escaped</a>
      <a href="https://example.com/" rel="noopener noreferrer" data-v-0>external</a>
      <a href="https://example.com/x" data-v-0>external-object</a>
      <a href="/x" data-v-0>external-bool</a>
      <a href="//example.com/x" rel="noopener noreferrer" data-v-0>protocol-relative</a>
      <a href="/x" rel="noopener noreferrer" target="_blank" data-v-0>blank</a>
      <a href="/x" data-v-0>replace</a>
      <a href="#hash" data-v-0>hash</a>
      <a data-v-0>empty</a>
      <a href="/href" data-v-0>href</a><span data-v-0>/nuxt-link/ssr-static|/nuxt-link/ssr-static|true|true</span>
      <a href="/nuxt-link/ssr-static/abc" data-v-0><span data-v-0>nuxt-link-ssr-static-id|false</span></a>
      <a aria-current="page" href="/nuxt-link/ssr-static" class="foo-active-class bar-exact-active-class" data-v-0>
      <a href="/" data-v-0>nested</a></a>
      <a aria-current="page" href="/nuxt-link/ssr-static" class="foo-active-class bar-exact-active-class" data-v-0>listener</a>
      <a href="/nuxt-link/ssr-static/abc" data-v-0><!-- only a comment --></a>
      <a href="/nuxt-link/ssr-static/abc" data-v-0><span data-v-0>async child</span></a>
      <a href="/nuxt-link/ssr-static/abc" data-v-0> dynamic </a>
      <a href="/nuxt-link/ssr-static/abc" data-v-0>same-class</a>
      <a aria-current="page" href="/nuxt-link/ssr-static" class="same" data-v-0>same-class-parent</a><!--[-->
      <a href="/" data-v-0>list</a>
      <a href="/nuxt-link/ssr-static/abc" data-v-0>list</a><!--]--><span data-v-0 data-v-1><!--[-->
      <a href="/nuxt-link/ssr-static/abc" data-v-0 data-v-1-s>slotted</a><!--]--></span>"
    `)
  })

  it.skipIf(!componentProjects)('navigates with static anchors on the client', async () => {
    const { page, pageErrors } = await renderPage('/nuxt-link/ssr-static')
    const link = (text: string) => page.locator('#ssr-static-links > a', { hasText: new RegExp(`^${text}$`) })
    expect(await page.evaluate(() => !!(window.useNuxtApp?.() as { _inlineLinks?: unknown })._inlineLinks)).toBe(!isDev)

    await link('child').click()
    await page.waitForFunction(() => window.useNuxtApp?.()._route.fullPath === '/nuxt-link/ssr-static/abc')
    await expect.poll(() => link('child').getAttribute('aria-current')).toBe('page')
    expect(await link('child').getAttribute('class')).toBe('foo-active-class bar-exact-active-class')
    expect(await link('self').getAttribute('aria-current')).toBeNull()
    expect(await link('self').getAttribute('class')).toBe('foo-active-class')

    expect(pageErrors).toEqual([])
    await page.close()
  })

  it.skipIf(!once)('respects external links in edge cases', async () => {
    const html = await $fetch<string>('/nuxt-link/custom-external')
    const hrefs = html.match(/<a[^>]*href="[^"]+"/g)
    expect(hrefs).toMatchInlineSnapshot(`
      [
        "<a href="https://thehackernews.com/2024/01/urgent-upgrade-gitlab-critical.html"",
        "<a href="https://thehackernews.com/2024/01/urgent-upgrade-gitlab-critical.html"",
        "<a href="/missing-page/"",
        "<a href="/missing-page/"",
      ]
    `)

    const { page, consoleLogs } = await renderPage('/nuxt-link/custom-external')
    const warnings = consoleLogs.filter(c => c.text.includes('No match found for location'))
    expect(warnings).toMatchInlineSnapshot(`[]`)
    await page.close()
  })

  it.skipIf(!componentProjects)('renders internal anchors like `<RouterLink>`, without an empty class', async () => {
    const html = await $fetch<string>('/parent/link-state')

    const attributes = (html: string, attribute: string) => {
      const anchors: Record<string, string[]> = {}
      for (const [anchor] of html.matchAll(/<a [^>]*>/g)) {
        const name = anchor.match(new RegExp(`${attribute}="([^"]*)"`))?.[1]
        if (name) {
          anchors[name] = anchor.slice(3, -1).trim().split(/\s+(?=[\w-]+=)/).filter(a => !a.startsWith(attribute)).sort()
        }
      }
      return anchors
    }

    const nuxtLinks = attributes(html, 'data-nuxt-link')
    const routerLinks = attributes(html, 'data-router-link')

    expect(Object.keys(nuxtLinks).sort()).toEqual(['active', 'exact', 'inactive', 'query'])
    for (const name in nuxtLinks) {
      expect(nuxtLinks[name], name).toEqual(routerLinks[name]!.filter(a => a !== 'class=""'))
    }
    expect(nuxtLinks).toMatchInlineSnapshot(`
      {
        "active": [
          "class="foo-active-class"",
          "href="/parent"",
        ],
        "exact": [
          "aria-current="page"",
          "class="foo-active-class bar-exact-active-class"",
          "href="/parent/link-state"",
        ],
        "inactive": [
          "href="/nuxt-link/trailing-slash"",
        ],
        "query": [
          "aria-current="page"",
          "class="foo-active-class bar-exact-active-class"",
          "href="/parent/link-state?a=1"",
        ],
      }
    `)

    await expectNoClientErrors('/parent/link-state')
  })

  it.skipIf(!once)('preserves route state', async () => {
    const { page } = await renderPage('/nuxt-link/trailing-slash')

    for (const selector of ['nuxt-link', 'router-link', 'link-with-trailing-slash', 'link-without-trailing-slash']) {
      await page.locator(`.${selector}[href*=with-state]`).click()
      await page.getByTestId('window-state').getByText('bar').waitFor()

      await page.locator(`.${selector}[href*=without-state]`).click()
      await page.waitForFunction(() => window.useNuxtApp?.()._route.fullPath.includes('without-state'))
      expect(await page.getByTestId('window-state').innerText()).not.toContain('bar')
    }

    await page.close()
  })
})

describe.skipIf(!once)('head tags', () => {
  it('SSR should render tags', async () => {
    const headHtml = await $fetch<string>('/head')

    expect(headHtml).toContain('<title>Using a dynamic component - Title Template Fn Change</title>')
    expect(headHtml).not.toContain('<meta name="description" content="first">')
    expect(headHtml).toContain('<meta charset="utf-16">')
    expect(headHtml.match('meta charset')!.length).toEqual(1)
    expect(headHtml).toContain('<meta name="viewport" content="width=1024, initial-scale=1">')
    expect(headHtml.match('meta name="viewport"')!.length).toEqual(1)
    expect(headHtml).not.toContain('<meta charset="utf-8">')
    expect(headHtml).toContain('<meta name="description" content="overriding with an inline useHead call">')
    expect(headHtml).toMatch(/<html[^>]*class="html-attrs-test"/)
    expect(headHtml).toMatch(/<body[^>]*class="body-attrs-test"/)

    expect(headHtml).toContain('<meta http-equiv="content-security-policy" content="default-src https">')

    const bodyHtml = headHtml.match(/<body[^>]*>(.*)<\/body>/s)![1]
    expect(bodyHtml).toContain('<script src="https://a-body-appended-script.com"></script>')

    const indexHtml = await $fetch<string>('/')
    expect(indexHtml).toContain('<meta charset="utf-8">')
    expect(indexHtml).toContain('<title>Basic fixture</title>')
  })

  it('SSR script setup should render tags', async () => {
    const headHtml = await $fetch<string>('/head-script-setup')

    expect(headHtml).toContain('<title>head script setup - Nuxt Playground</title>')
    expect(headHtml).toContain('<meta property="og:title" content="head script setup - Nuxt Playground">')
    expect(headHtml).toContain('<meta name="description" content="head script setup description for Nuxt Playground">')
    expect(headHtml).toContain('>/* Custom styles */</style>')
    expect(headHtml).not.toContain('<script id="xss-script">')
    expect(headHtml).toContain('<meta content="0;javascript:alert(1)">')
  })

  it('should deduplicate head tags with key', async () => {
    const page = await createPage('/head-component')
    await page.waitForFunction(() => window.useNuxtApp?.() && !window.useNuxtApp?.().isHydrating)

    expect(await page.locator('link[data-hid="dedupe-key"]').count()).toBe(1)
    expect(await page.locator('link[data-hid="dedupe-key"]').getAttribute('href')).toBe('client')
    expect(await page.locator('link[data-hid="dedupe-key"]').getAttribute('rel')).toBe('x-test')

    await page.close()

    const html = await $fetch<string>('/head-component')
    expect((html.match(/data-hid="dedupe-key"/g) || []).length).toBe(1)
    expect(html).toContain('<link rel="x-test" href="server" data-hid="dedupe-key">')
  })
})

describe.skipIf(!once)('navigate', () => {
  it.each([
    ['/navigate-to/', 301, '/'],
    ['/navigate-to-early-return', 301, '/'],
    ['/navigate-to-external', 302, '/'],
    ['/navigate-to-error', 302, '/setup-should-not-run'],
    ['/redirect-with-encode', 302, encodeURI('/cœur') + '?redirected=' + encodeURIComponent('https://google.com')],
    ['/navigate-to-redirect', 307, '/'],
    ['/navigate-to-encoded-query', 302, '/?callback=/other'],
    ['/navigate-to-encoded-query-code', 307, '/?callback=/other'],
    ['/navigate-to-encoded-space', 302, '/?q=a+b'],
    ['/navigate-to-external/', 302, 'https://example.com/?redirect=false#test'],
    ['/navigate-to-api', 302, '/api/test'],
  ])('redirects %s with %i to %s', async (path, status, location) => {
    const res = await fetch(path, { redirect: 'manual' })
    expect(res.headers.get('location')).toEqual(location)
    expect(res.status).toEqual(status)
  })

  it('stops running setup code after `await navigateTo()` on client-side navigation', async () => {
    const { page } = await renderPage('/')

    await page.evaluate(() => (window.useNuxtApp!() as unknown as { $router: { push: (to: string) => void } }).$router.push('/navigate-to-early-return'))
    await page.waitForFunction(() => window.useNuxtApp?.()?._route.fullPath === '/')
    await page.waitForTimeout(200)

    expect(new URL(page.url()).pathname).toBe('/')
    await page.close()
  })

  it('respects redirects + headers in middleware', async () => {
    const res = await fetch('/navigate-some-path/', { redirect: 'manual', headers: { 'trailing-slash': 'true' } })
    expect(res.headers.get('location')).toEqual('/navigate-some-path')
    expect(res.status).toEqual(307)
    expect(await res.text()).toMatchInlineSnapshot('"<!DOCTYPE html><html><head><meta http-equiv="refresh" content="0; url=/navigate-some-path"></head></html>"')
  })

  it('preserves cookies set during render on a redirect response', async () => {
    const res = await fetch('/cookie-then-redirect', { redirect: 'manual' })
    expect(res.status).toEqual(302)
    expect(res.headers.get('location')).toEqual('/')
    expect(res.headers.get('set-cookie')).toContain('set-before-redirect=redirected')
  })

  it('supports directly aborting navigation on SSR', async () => {
    const { status } = await fetch('/navigate-to-false', { redirect: 'manual' })
    expect(status).toEqual(404)
  })

  it('encodes HTML-significant characters in external redirect body', async () => {
    const res = await fetch('/navigate-to-external-encode', { redirect: 'manual' })
    const body = await res.text()
    expect(res.status).toEqual(302)
    expect(res.headers.get('location')).not.toContain('<')
    expect(res.headers.get('location')).not.toContain('>')
    const content = body.match(/content="0; url=([^"]*)"/)?.[1] ?? ''
    expect(content).not.toMatch(/[<>"]/)
    expect(content).toContain('&amp;')
    expect(content).toContain('&#x27;')
  })

  it('preserves query string separators in SSR redirect body', async () => {
    const res = await fetch('/navigate-to-query-params', { redirect: 'manual' })
    const body = await res.text()
    expect(res.status).toEqual(302)
    // https://github.com/nuxt/nuxt/issues/35475
    expect(res.headers.get('location')).toEqual('/navigate-some-path?a=a&b=b&c=c')
    const content = body.match(/content="0; url=([^"]*)"/)?.[1] ?? ''
    expect(content).not.toContain('%26')
    expect(content).toContain('a=a&amp;b=b&amp;c=c')
  })

  it.each([
    '/..//evil.com',
    '/.//evil.com',
    '/%2e%2e//evil.com',
    '/app/..//evil.com',
  ])('rejects protocol-relative redirect target via path normalization (%s)', async (next) => {
    const res = await fetch('/navigate-to-open-redirect?next=' + encodeURIComponent(next), { redirect: 'manual' })
    const location = res.headers.get('location') || ''
    expect(location.startsWith('//')).toBe(false)
    const body = await res.text()
    const content = body.match(/content="0; url=([^"]*)"/)?.[1] ?? ''
    expect(content.startsWith('//')).toBe(false)
  })
})

describe('preserves current instance', () => {
  // TODO: re-enable when https://github.com/nuxt/nuxt/issues/15164 is resolved
  it.skipIf(isWindows || !(oncePerBuild || oncePerContext))('should not lose current nuxt app after await in vue component', async () => {
    const requests = await Promise.all(Array.from({ length: 100 }).map(() => $fetch<string>('/instance/next-request')))
    for (const html of requests) {
      expect(html).toContain('This should be true: true')
    }
  })

  describe.skipIf(!oncePerContext)('with concurrent requests resuming from a shared promise', () => {
    let round = 0

    async function race (mode: 'direct' | 'rejected' | 'nested', componentHops: number, pluginHops: number) {
      const id = `${mode}-${componentHops}-${pluginHops}-${round++}`
      const component = $fetch<string>(`/instance/shared-component?id=${id}&hops=${componentHops}`, { headers: { 'x-user': `component-${id}` } })
      const plugin = $fetch<string>(`/instance/shared-plugin?id=${id}&hops=${pluginHops}&mode=${mode}`, { headers: { 'x-user': `plugin-${id}` } })
      const [componentHtml, pluginHtml] = await Promise.all([component, plugin])
      return { id, componentHtml, pluginHtml, data: parseData(pluginHtml).script.data }
    }

    const offsets = 12
    const cases = [
      ...Array.from({ length: offsets }, (_, hops) => [hops, 0] as const),
      ...Array.from({ length: offsets - 1 }, (_, hops) => [0, hops + 1] as const),
    ]

    it.each(cases)('should keep each request\'s context in plugins (component offset %i, plugin offset %i)', async (componentHops, pluginHops) => {
      const { id, componentHtml, pluginHtml, data } = await race('direct', componentHops, pluginHops)

      expect(componentHtml).toContain(`<p id="user">component-${id}</p>`)
      expect(pluginHtml).not.toContain(`component-${id}`)
      expect(data).toMatchObject({
        direct: { user: `plugin-${id}`, route: '/instance/shared-plugin' },
        sync: { user: `plugin-${id}`, scope: true },
      })
    })

    it.each(cases)('should keep each request\'s context in plugins after a rejected await (component offset %i, plugin offset %i)', async (componentHops, pluginHops) => {
      const { id, componentHtml, pluginHtml, data } = await race('rejected', componentHops, pluginHops)

      expect(componentHtml).toContain(`<p id="user">component-${id}</p>`)
      expect(pluginHtml).not.toContain(`component-${id}`)
      expect(data).toMatchObject({
        rejected: { user: `plugin-${id}`, route: '/instance/shared-plugin' },
        sync: { user: `plugin-${id}`, scope: true },
      })
    })

    it.skipIf(!asyncContext).each(cases)('should keep each request\'s context after an untransformed await (component offset %i, plugin offset %i)', async (componentHops, pluginHops) => {
      const { id, componentHtml, pluginHtml, data } = await race('nested', componentHops, pluginHops)

      expect(componentHtml).toContain(`<p id="user">component-${id}</p>`)
      expect(pluginHtml).not.toContain(`component-${id}`)
      expect(data).toMatchObject({
        nested: { user: `plugin-${id}`, route: '/instance/shared-plugin' },
        sync: { user: `plugin-${id}`, scope: true },
      })
    })
  })
})

describe.skipIf(!oncePerEnv)('errors', () => {
  it('should render the error page for a request that accepts JSON', async () => {
    const res = await fetch('/error', {
      headers: {
        accept: 'application/json',
      },
    })
    expect(res.status).toBe(422)
    expect(res.statusText).toBe('This is a custom error')
    expect(res.headers.get('content-type')).toContain('text/html')
    expect(await res.text()).toContain('This is a custom error')
  })

  it('should return JSON for a server route error', async () => {
    const res = await fetch('/api/error', {
      headers: {
        accept: 'text/html',
      },
    })
    expect(res.status).toBe(400)
    expect(res.headers.get('content-type')).toContain('application/json')
  })

  it.skipIf(isDev)('should not let a missing build asset be cached', async () => {
    const res = await fetch('/_nuxt/missing-chunk.js')
    expect(res.status).toBe(404)
    expect(res.headers.get('cache-control')).toBe(isNitropack ? 'no-cache' : 'no-store')
  })

  it('should not let an error from a cached route be cached', async () => {
    const counts: number[] = []
    for (let i = 0; i < 2; i++) {
      const res = await fetch('/api/cached-error', { headers: { accept: 'application/json' } })
      expect(res.status).toBe(404)
      expect(res.headers.get('cache-control')).toBe('no-cache')
      counts.push((await res.json()).data.count)
    }
    expect(counts[1]).toBe(counts[0]! + 1)
  })

  it('should not let a page error be cached', async () => {
    for (const accept of ['text/html', 'application/json']) {
      const res = await fetch('/error/not-found', { headers: { accept } })
      expect(res.status).toBe(404)
      expect(res.headers.get('cache-control')).toBe('no-cache')
    }
  })

  it('should not let a page error outside a route rule be cached', async () => {
    for (const path of ['/page-that-does-not-exist', '/error-cause']) {
      for (const accept of ['text/html', 'application/json']) {
        const res = await fetch(path, { headers: { accept } })
        expect([res.status, res.headers.get('cache-control')]).toEqual([path === '/error-cause' ? 500 : 404, 'no-cache'])
      }
    }
  })

  it('should keep the route rule cache-control on an error response a handler returns', async () => {
    const res = await fetch('/api/returned-error')
    expect(res.status).toBe(404)
    expect(res.headers.get('cache-control')).toBe('public, max-age=60')
  })

  it('should map a createError status thrown in a page to the HTTP status', async () => {
    const res = await fetch('/error/not-found', {
      headers: {
        accept: 'application/json',
      },
    })
    expect(res.status).toBe(404)
    expect(res.statusText).toBe('This page does not exist')

    const html = await fetch('/error/not-found').then(r => r.text())
    expect(html).toContain('This page does not exist')
  })

  it('should render the error page of a plugin error when an `app:error` hook rejects on the server', async () => {
    const res = await fetch('/?hook-rejection=server', { headers: { accept: 'text/html' } })
    expect(res.status).toBe(418)
    const html = await res.text()
    expect(html).toContain('This is the error page')
    expect(html).toContain('plugin failed')
  })

  it('should render the error page of a plugin error when an `app:error` hook rejects on the client', async () => {
    const { page, consoleLogs } = await renderPage('/?hook-rejection=client')

    await page.getByText('This is the error page').waitFor()
    expect(await page.textContent('h1')).toBe('plugin failed')
    expect(consoleLogs.some(log => log.type === 'error' && log.text.includes('Error in `app:error` hook'))).toBe(true)

    await page.close()
  })

  it('should send the error page typed and structured values in the payload', async () => {
    const errorPayload = async (path: string) => {
      const html = await fetch(path, { headers: { accept: 'text/html' } }).then(r => r.text())
      const data = JSON.parse(html.match(/__NUXT_DATA__[^>]*>(.*?)<\/script>/s)![1]!)
      // the root entry is wrapped when the payload is reactive, so its index varies
      const root = data[Array.isArray(data[0]) ? data[0][1] : 0]
      return { data, error: data[root.error] }
    }

    const { data, error } = await errorPayload('/error')
    expect(data[error.status]).toBe(422)
    expect(data[error.statusText]).toBe('This is a custom error')
    expect(data[error.fatal]).toBe(true)
    // https://github.com/nuxt/nuxt/issues/29182
    expect(data[error.__nuxt_error]).toBe(true)

    const notFound = await errorPayload('/error/not-found')
    expect(notFound.data[notFound.data[notFound.error.data].reason]).toBe('missing')
  })

  it('should expose a recognisable NuxtError on the client error page', async () => {
    const { page } = await renderPage('/error/not-found')
    await page.waitForFunction(() => window.useNuxtApp?.() && !window.useNuxtApp?.().isHydrating)

    expect(await page.evaluate(() => {
      const error = window.useNuxtApp!().payload.error as any
      return { recognised: '__nuxt_error' in error, status: error.status, data: error.data }
    })).toEqual({ recognised: true, status: 404, data: { reason: 'missing' } })

    await page.close()
  })

  it('should render a HTML error page', async () => {
    const res = await fetch('/error')
    expect(res.headers.get('Set-Cookie')).toBe('set-in-plugin=true; Path=/, some-error=was%20set; Path=/')
    expect(await res.text()).toContain('This is a custom error')
  })

  it('should only send the cookies of the current request with a reused error', async () => {
    for (const who of ['alice', 'bob']) {
      const res = await fetch(`/error/shared?who=${who}`, { headers: { accept: 'text/html' } })
      expect(res.status).toBe(418)
      expect(res.headers.getSetCookie().filter(cookie => cookie.startsWith('shared-error-who='))).toEqual([`shared-error-who=${who}; Path=/`])
    }
  })

  it('should expose error causes only to development error pages', async () => {
    const htmlResponse = await fetch('/error-cause', {
      headers: { accept: 'text/html' },
    })
    const html = await htmlResponse.text()

    expect(html).toContain('createError message')
    if (isDev) {
      expect(html).toContain('Cause: inner error')
      expect(html).toMatch(/Cause stack:[^<]*inner error[^<]*at setup/)
      expect(html).toContain('Root cause: root cause')
      expect(html).toMatch(/Root cause stack:[^<]*root cause[^<]*at setup/)
    } else {
      expect(html).not.toContain('inner error')
      expect(html).not.toContain('root cause')
    }
  })

  it.skipIf(isDev)('should not expose the details of an upstream failure the app did not handle', async () => {
    const res = await fetch('/error/upstream', { headers: { accept: 'text/html' } })
    expect(res.status).toBe(502)
    const html = await res.text()
    expect(html).toContain('This is the error page')
    expect(html).not.toMatch(/upstream-failure|upstream-token|upstream-secret/)

    const json = await fetch('/error/upstream', { headers: { accept: 'application/json' } }).then(r => r.text())
    expect(json).not.toMatch(/upstream-failure|upstream-token|upstream-secret/)
  })

  it('should mask non-HTTP errors thrown in useAsyncData outside development', async () => {
    const thrownError = isDev ? '500 connect ECONNREFUSED 10.0.0.3:5432 thrown-secret' : '500 Internal Server Error'
    const html = await $fetch<string>('/error/upstream-async-data')
    if (!isDev) {
      expect(html).not.toMatch(/10\.0\.0\.3|thrown-secret/)
    }
    expect(html.match(/id="thrown-error"[^>]*>([^<]*)</)![1]!.trim()).toBe(thrownError)
    expect(html.match(/id="http-error"[^>]*>([^<]*)</)![1]!.trim()).toBe('422 Invalid input invalid-input')
    expect(html).toContain('upstream-secret')

    const { page } = await renderPage('/error/upstream-async-data')
    await page.waitForFunction(() => window.useNuxtApp?.() && !window.useNuxtApp!().isHydrating)
    expect(await page.innerText('#thrown-error')).toBe(thrownError)
    expect(await page.innerText('#http-error')).toBe('422 Invalid input invalid-input')
    expect(await page.innerText('#fetch-error')).toMatch(/^502 .*upstream-secret/)
    await page.close()
  })

  it('should keep the status and data of a fetch error caught by a server-side error boundary', async () => {
    const thrownError = isDev ? '500 connect ECONNREFUSED 10.0.0.3:5432 thrown-secret' : '500 Internal Server Error'
    const noStatusError = isDev ? '500 network failure no-status-secret' : '500 Internal Server Error'

    const html = await $fetch<string>('/error/error-boundary-fetch')
    expect(html).toContain('422 missing-fetch-error')
    if (!isDev) {
      expect(html).not.toMatch(/thrown-secret|no-status-secret/)
    }
    expect(html.match(/id="thrown-error"[^>]*>([^<]*)</)![1]!.trim()).toBe(thrownError)
    expect(html.match(/id="fetch-no-status-error"[^>]*>([^<]*)</)![1]!.trim()).toBe(noStatusError)

    const { script: payload } = parseData(html)
    const fetchError = Object.values(payload.state).find((value: any) => value?.data?.reason === 'missing-fetch-error')
    expect(fetchError).toMatchObject({
      status: 422,
      message: expect.stringContaining('/api/error-boundary-fetch'),
      data: { reason: 'missing-fetch-error' },
    })
    if (!isDev) {
      expect(JSON.stringify(payload)).not.toMatch(/thrown-secret|no-status-secret/)
    }

    const { page } = await renderPage('/error/error-boundary-fetch')
    await page.waitForFunction(() => window.useNuxtApp?.() && !window.useNuxtApp!().isHydrating)
    expect(await page.innerText('#fetch-error')).toContain('422 missing-fetch-error')
    expect(await page.innerText('#thrown-error')).toBe(thrownError)
    expect(await page.innerText('#fetch-no-status-error')).toBe(noStatusError)
    await page.close()
  })

  it('should render the app error page when accessing error route directly', async () => {
    const res = await fetch('/__nuxt_error', {
      headers: {
        accept: 'text/html',
      },
    })
    expect(res.status).toBe(404)
    const html = await res.text()
    expect(html).toContain('This is the error page 😱')
    expect(html).toContain('Page Not Found: /__nuxt_error')
  })

  it('should not recursively throw an error when there is an error rendering the error page', async () => {
    const res = await $fetch<string>('/', {
      headers: {
        'x-test-recurse-error': 'true',
        'accept': 'text/html',
      },
    })
    expect(typeof res).toBe('string')
    expect(res).toContain('Hello Nuxt 3!')
  })

  it.skipIf(isDev)('should server-render the static error page', async () => {
    // @ts-expect-error ssssh! untyped secret property
    const publicDir = useTestContext().nuxt._nitro.options.output.publicDir
    const html = await readFile(join(publicDir, '404.html'), 'utf-8')

    expect(html).toContain('This is the error page 😱')
    expect(html).toContain('<title>Error: 404 - Fixture</title>')

    const { script, attrs } = parseData(html)
    expect(attrs['data-ssr']).toBe('true')
    expect(script.error).toMatchObject({ status: 404, statusText: 'Page Not Found' })
    expect(script.path).toBeUndefined()
    expect(script.error.url).toBeUndefined()
  })
})

describe.skipIf(!once)('error boundaries', () => {
  it('should allow catching errors within error boundaries', async () => {
    const { page, pageErrors, consoleLogs } = await renderPage('/error/error-boundary')
    await page.getByText('This is the error rendering').first().waitFor()
    expect(pageErrors).toEqual([])
    expect(consoleLogs.filter(log => log.type === 'error' || log.type === 'warning')).toEqual([])
    await page.close()
  })

  it('should catch server-side errors within error boundaries', async () => {
    const res = await fetch('/error/error-boundary-ssr')
    expect(res.status).toBe(200)
    const html = await res.text()

    expect(html).toContain('Content outside the boundary is still rendered')
    expect(html).not.toContain('nuxt-error-page')

    expect(html).toContain('sync boundary caught: ')
    expect(html).not.toContain('ssr-boundary-sync-default')
    expect(html).toContain('async boundary caught: ')
    expect(html).not.toContain('ssr-boundary-async-default')
    expect(html).toContain('nested async boundary caught an error')
    expect(html).not.toContain('break-in-async-setup-wrapper')

    expect(html).toContain('nuxt error caught: 418 I am a teapot {&quot;flavour&quot;:&quot;earl grey&quot;}')

    expect(html).toContain('retry boundary caught an error')
    expect(html).not.toContain('ssr-boundary-retry-default')
    if (isDev) {
      expect(html).toContain('retry-fails boundary caught: thrown on server')
    } else {
      expect(html).toContain('retry-fails boundary caught: Internal Server Error')
      expect(html).not.toContain('thrown on server')
    }

    expect(html).toContain('retry-sibling boundary caught an error')
    expect(html).not.toContain('ssr-boundary-retry-counter')

    expect(html).toContain('Sugar Counter 12 x 2 = 24')
    expect(html).not.toContain('this should never render')

    const { page, pageErrors, consoleLogs } = await renderPage('/error/error-boundary-ssr')

    expect(await page.locator('.ssr-boundary-sync-error').count()).toBe(1)
    expect(await page.locator('.ssr-boundary-nuxt-error').innerText()).toContain('418 I am a teapot {"flavour":"earl grey"}')

    await page.locator('.ssr-boundary-retry-default').waitFor()
    expect(await page.locator('.ssr-boundary-retry-error').count()).toBe(0)
    await page.getByText('retry-fails boundary caught: thrown on client').waitFor()

    expect(await page.locator('.ssr-boundary-retry-sibling-error').count()).toBe(0)
    expect(await page.locator('#ssr-boundary-retry-counter').innerText()).toContain('Sugar Counter 12 x 1 = 12')
    await page.locator('#increment-multiplier').click()
    await page.locator('#ssr-boundary-retry-counter', { hasText: 'Sugar Counter 12 x 2 = 24' }).waitFor()

    await page.locator('#clear-sync-error').click()
    await page.locator('.ssr-boundary-sync-default').waitFor()
    expect(await page.locator('.ssr-boundary-sync-error').count()).toBe(0)

    await page.locator('#ssr-boundary-counter button').click()
    expect(await page.locator('#ssr-boundary-counter').innerText()).toContain('Sugar Counter 13 x 2 = 26')

    expect(pageErrors).toEqual([])
    expect(consoleLogs.filter(l => l.type === 'error').map(l => l.text)).toEqual([])
    expect(consoleLogs.filter(l => l.type === 'warning' && l.text.includes('Hydration')).map(l => l.text)).toEqual([])
    await page.close()
  })
})

describe('composables', () => {
  it.skipIf(!once).each(['/once', '/once-nav-initial'])('`callOnce` should run code once (%s)', async (path) => {
    const html = await $fetch<string>(path)

    expect(html).toContain('once.vue')
    expect(html).toContain('once: 2')

    const { page } = await renderPage(path)
    expect(await page.getByText('once:').textContent()).toContain('once: 2')
    await page.close()
  })

  it.skipIf(!once)('`callOnce` navigation mode in middleware should not rerun on hydration', async () => {
    expect(await $fetch<string>('/once-nav-middleware')).toContain('once-middleware: 1')

    const { page } = await renderPage('/once-nav-middleware')
    expect(await page.getByText('once-middleware:').textContent()).toBe('once-middleware: 1')

    await page.getByText('next').click()
    await page.getByText('once-middleware: 2').waitFor()
    await page.close()
  })

  it.skipIf(!oncePerBuild)('`useId` should generate unique ids', async () => {
    // TODO: work around interesting Vue bug where async components are loaded in a different order on first import
    await $fetch<string>('/use-id')

    const sanitiseHTML = (html: string) => html.replace(/ data-[^= ]+="[^"]+"/g, '').replace(/<!--[[\]]-->/, '')

    const serverHTML = await $fetch<string>('/use-id').then(html => sanitiseHTML(html.match(/<form.*<\/form>/)![0]))
    const ids = serverHTML.match(/id="[^"]*"/g)?.map(id => id.replace(/id="([^"]*)"/, '$1')) as string[]
    const renderedForm = [
      `<h2 id="${ids[0]}"> id: ${ids[0]}</h2><div><label for="${ids[1]}">Email</label><input id="${ids[1]}" name="email" type="email"><label for="${ids[2]}">Password</label><input id="${ids[2]}" name="password" type="password"></div>`,
      `<div><label for="${ids[3]}">Email</label><input id="${ids[3]}" name="email" type="email"><label for="${ids[4]}">Password</label><input id="${ids[4]}" name="password" type="password"></div>`,
    ]
    const clientOnlyServer = '<span></span>'
    expect(serverHTML).toEqual(`<form>${renderedForm.join(clientOnlyServer)}</form>`)

    const { page, pageErrors } = await renderPage('/use-id')
    const clientHTML = await page.innerHTML('form')
    const clientIds = clientHTML
      .match(/id="[^"]*"/g)?.map(id => id.replace(/id="([^"]*)"/, '$1'))
      .filter(i => !ids.includes(i)) as string[]
    const clientOnlyClient = `<div><label for="${clientIds[0]}">Email</label><input id="${clientIds[0]}" name="email" type="email"><label for="${clientIds[1]}">Password</label><input id="${clientIds[1]}" name="password" type="password"></div>`
    expect(sanitiseHTML(clientHTML)).toEqual(`${renderedForm.join(clientOnlyClient)}`)
    expect(pageErrors).toEqual([])
    await page.close()
  })
  it.skipIf(!once).each(['/use-id-server-prefetch', '/use-id-preload-payload'])('`useId` should work with server prefetch hooks (%s)', async (path) => {
    const html = await $fetch<string>(path)
    expect(html).toContain('<div>v-0-0-0</div>')
    await expectNoClientErrors(path)
  })
})

describe.skipIf(!once)('middlewares', () => {
  it('should redirect to index with global middleware', async () => {
    const html = await $fetch<string>('/redirect/')
    expect(html).toContain('Hello Nuxt 3!')
  })

  it('should allow redirection from a non-existent route with `ssr: false`', async () => {
    const page = await createPage('/redirect/catchall')

    expect(await page.getByRole('heading').textContent()).toMatchInlineSnapshot('"[...slug].vue"')
    await page.close()
  })

  it('should allow aborting navigation on server-side', async () => {
    const res = await fetch('/?abort', {
      headers: {
        accept: 'application/json',
      },
    })
    expect(res.status).toEqual(401)
  })

  it('should allow aborting navigation fatally on client-side', async () => {
    const html = await $fetch<string>('/middleware-abort')
    expect(html).not.toContain('This is the error page')
    const { page } = await renderPage('/middleware-abort')
    await page.waitForFunction(() => document.body.innerHTML.includes('This is the error page'))
    await page.close()
  })

  it.each([
    ['/auth', 'auth: Injected by injectAuth middleware'],
    ['/no-auth', 'auth: '],
  ])('should only run named middleware on the pages that use it (%s)', async (path, content) => {
    const html = await $fetch<string>(path)
    expect(html).toContain(content)
    expect(html.includes('Injected by injectAuth middleware')).toBe(path === '/auth')
  })
})

describe.skipIf(!oncePerEnv)('plugins', () => {
  it('runs sync, async and dependent plugins', async () => {
    const html = await $fetch<string>('/plugins')
    expect(html).toContain('myPlugin: Injected by my-plugin')
    expect(html).toContain('asyncPlugin: Async plugin works! 123')
    expect(html).toContain('useFetch works!')
    expect(html).toContain('dependsOnPlugin: Plugin with environment-specific dependencies works!')
    await expectNoClientErrors('/plugins')
  })
})

describe.skipIf(!once)('layouts', () => {
  it.each([
    ['/with-layout', ['with-layout.vue', 'Custom Layout:']],
    ['/with-layout-props', ['with-layout-props.vue', 'Custom Layout:', 'set props from page meta']],
    ['/with-dynamic-layout', ['with-dynamic-layout', 'Custom Layout:', 'set from sets-layouts middleware', 'middleware layout: custom']],
    ['/with-computed-layout', ['with-computed-layout', 'Custom Layout']],
    ['/layouts/with-props', ['some prop was passed']],
  ])('should render and hydrate the layout of %s', async (path, contents) => {
    const html = await $fetch<string>(path)
    for (const content of contents) {
      expect(html).toContain(content)
    }
    await expectNoClientErrors(path)
  })
})

describe.skipIf(!oncePerBuild)('composable tree shaking', () => {
  it('should work', async () => {
    const html = await $fetch<string>('/tree-shake')

    expect(html).toContain('Tree Shake Example')

    const { page, pageErrors } = await renderPage('/tree-shake')
    expect(await page.$eval('h1', e => getComputedStyle(e).color)).toBe('rgb(255, 192, 203)')

    expect(pageErrors).toEqual([])

    await page.close()
  })
})

describe.skipIf(!once)('ignore list', () => {
  it('should ignore composable files in .nuxtignore', async () => {
    const html = await $fetch<string>('/ignore/composables')
    expect(html).toContain('was import ignored: true')
  })
  it('should ignore scanned nitro handlers in .nuxtignore', async () => {
    const { status } = await fetch('/ignore/scanned')
    expect(status).toBe(404)
  })
  it('should ignore public assets in .nuxtignore', async () => {
    const { status } = await fetch('/ignore/public-asset')
    expect(status).toBe(404)
  })
})

describe.skipIf(!componentProjects)('server tree shaking', () => {
  it('should work', async () => {
    const html = await $fetch<string>('/client')

    expect(html).toContain('This page should not crash when rendered')
    expect(html).toContain('fallback for ClientOnly')
    expect(html).not.toContain('rendered client-side')
    expect(html).not.toContain('id="client-side"')

    const { page } = await renderPage('/client')
    await page.waitForFunction(() => window.useNuxtApp?.())
    expect(await page.$eval('.red', e => getComputedStyle(e).color)).toBe('rgb(255, 0, 0)')
    expect(await page.$eval('.blue', e => getComputedStyle(e).color)).toBe('rgb(0, 0, 255)')
    expect(await page.locator('#client-side').textContent()).toContain('This should be rendered client-side')

    await page.close()
  })
})

describe.skipIf(!oncePerBuild)('dependencies of code in node_modules', () => {
  // https://github.com/nuxt/nuxt/issues/22077
  it('resolves them from the importing package rather than the project', async () => {
    const html = await $fetch<string>('/foo')
    expect(html).toContain('Plugin | nested dependency: nested dependency of foo')
  })
})

describe.skipIf(!once)('extends support', () => {
  it('renders layer layout, page, component, middleware, composable and plugin together', async () => {
    const html = await $fetch<string>('/foo')
    expect(html).toContain('Extended layout from foo')
    expect(html).toContain('Extended page from foo')
    expect(html).toContain('Extended component from foo')
    expect(html).toContain('Middleware | foo: Injected by extended middleware from foo')
    expect(html).toContain('from layer alias')
    expect(html).toContain('Composable | useExtendsFoo: foo')
    expect(html).toContain('Plugin | foo: String generated from foo plugin!')
  })

  it('extends [bar/layouts/override & bar/pages/override] over [foo/layouts/override & foo/pages/override]', async () => {
    const html = await $fetch<string>('/override')
    expect(html).toContain('Extended layout from bar')
    expect(html).toContain('Extended page from bar')
    expect(html).toContain('Extended component from bar')
    expect(html).toContain('Middleware | override: Injected by extended middleware from bar')
    expect(html).toContain('This child page should not be overridden by bar')
  })

  it('allows overriding composables', async () => {
    const html = await $fetch<string>('/extends')
    expect(html).toContain('test from project')
  })

  it('extends foo/server', async () => {
    expect(await $fetch<string>('/api/foo')).toBe('foo')
    const { headers } = await fetch('/')
    expect(headers.get('injected-header')).toEqual('foo')
  })

  it('extends foo/app/router.options & bar/app/router.options', async () => {
    const html: string = await $fetch<string>('/')
    const routerLinkClasses = html.match(/href="\/" class="([^"]*)"/)![1]!.split(' ')
    expect(routerLinkClasses).toContain('foo-active-class')
    expect(routerLinkClasses).toContain('bar-exact-active-class')
  })
})

// https://github.com/nuxt/nuxt/issues/6592
describe.skipIf(!oncePerEnv)('layout change not load page twice', () => {
  const cases = {
    '/with-layout': '/with-layout2',
    '/internal-layout/with-layout': '/internal-layout/with-layout2',
  }

  it.each(Object.entries(cases))('should not cause run of page setup to repeat if layout changed (%s)', async (path1, path2) => {
    const { page, consoleLogs } = await renderPage(path1)
    await page.click(`[href="${path2}"]`)
    await page.waitForSelector('#with-layout2')

    await page.waitForFunction(path => window.useNuxtApp?.()._route.fullPath === path, path2)
    await page.evaluate(() => new Promise(resolve => setTimeout(resolve, 10)))

    expect(consoleLogs.filter(l => l.text.includes('Layout2 Page Setup')).length).toBe(1)
    await page.close()
  })
})

describe.skipIf(!oncePerBuild)('automatically keyed composables', () => {
  it.each(['/keyed-composables', '/keyed-composables/local'])('should generate keys that match between server and client (%s)', async (path) => {
    const html = await $fetch<string>(path)
    expect(html).toContain('true')
    expect(html).not.toContain('false')
    await expectNoClientErrors(path)
  })
  it('should inject distinct keys for `#app`, `nuxt/app` and `#app/composables` barrel imports', async () => {
    const path = '/keyed-composables/barrel-import'
    expect(await $fetch<string>(path)).toContain('first:second:third')
    await expectNoClientErrors(path)
  })
})

describe.runIf(isDev && oncePerBuild && !isWebpack)('css links', () => {
  it('should not inject links to CSS files that are inlined', async () => {
    const html = await $fetch<string>('/inline-only-css')
    expect(html).toContain('--inline-only')
    expect(html).not.toContain('inline-only.css')
    expect(html).toContain('assets/plugin.css')
  })

  it('should emit a single link for globally-registered css', async () => {
    const html = await $fetch<string>('/')
    const links = html.match(/<link[^>]+global\.css[^>]*>/g) || []
    expect(links).toHaveLength(1)
  })

  it('should link null-byte virtual css through `/@id/`', async () => {
    const html = await $fetch<string>('/')
    expect(html).not.toContain('\0')
    const links = [...html.matchAll(/<link[^>]+href="([^"]*virtual-nul\.css)"[^>]*>/g)].map(m => m[1])
    expect(links).toEqual(['/_nuxt/@id/__x00__/virtual-nul.css'])
    expect(await $fetch<string>(links[0]!, { headers: { accept: 'text/css' } })).toMatch(/--virtual-nul:\s*red/)
  })
})

describe.skipIf(isDev || !oncePerBuild)('module identifiers', () => {
  it('injects SSR module identifiers for inline styles', async () => {
    const { page } = await renderPage('/ssr-modules')

    const modulesJson = await page.getAttribute('#ssr-modules', 'data-modules')
    const modules: string[] = modulesJson ? JSON.parse(modulesJson) : []

    expect(modules.length).toBeGreaterThan(0)
    expect(modules.every(id => typeof id === 'string' && id.length > 0)).toBe(true)

    await page.close()
  })
})

describe.skipIf(isDev || !oncePerBuild)('inlining component styles', () => {
  const globalCSS = [
    '--plugin:"plugin"', // CSS imported ambiently in JS/TS
    '--global:"global"', // global css from nuxt.config
  ]
  const nonGlobalCSS = [
    '{--assets:"assets"}', // <script>
    '{--postcss:"postcss"}', // <style lang=postcss>
    '{--scoped:"scoped"}', // <style lang=css>
    '{--shared-component:"shared-component"}', // styles in a chunk shared between pages
  ]
  const inlinedCSS = [
    ...globalCSS,
    ...nonGlobalCSS,
    '{--server-only-child:"server-only-child"}', // child of a server-only component
    '{--server-only:"server-only"}', // server-only component not in client build
    // webpack recovers a server-only component's styles from its SFC blocks alone
    ...isWebpack ? [] : ['{--server-only-imported:"server-only-imported"}'], // CSS imported by a server-only component
    // TODO: ideally both client/server components would have inlined css when used
    // '{--client-only:"client-only"}', // client-only component not in server build
    // TODO: currently functional component not associated with ssrContext (upstream bug or perf optimization?)
    // '{--functional:"functional"}', // CSS imported ambiently in a functional component
  ]
  // Lightning CSS (used by Rsbuild) merges adjacent rules with the same selector when minifying
  const normalizeStyle = (style: string) => builder === 'rsbuild' ? style.replace(/^\{|\}$/g, '') : style

  it('should inline styles', async () => {
    const html = await $fetch<string>('/styles')
    for (const style of inlinedCSS) {
      expect.soft(html).toContain(normalizeStyle(style))
    }
  })

  it('should inline global css when accessing a page with `ssr: false` override via route rules', async () => {
    const html = await $fetch<string>('/route-rules/spa')
    for (const style of globalCSS) {
      expect.soft(html).toContain(style)
    }
  })

  it.skipIf(isWebpack /* file is inlined */)('should emit assets referenced in inlined CSS', async () => {
    // @ts-expect-error ssssh! untyped secret property
    const publicDir = useTestContext().nuxt._nitro.options.output.publicDir
    const files = await readdir(join(publicDir, '_nuxt')).catch(() => [])
    expect(files.map(m => m.replace(/\.[\w-]+(\.\w+)$/, '$1'))).toContain('css-only-asset.svg')
  })

  it('should not include inlined CSS in generated CSS file', async () => {
    const html: string = await $fetch<string>('/styles')
    const cssFiles = new Set([...html.matchAll(/<link [^>]*href="([^"]*\.css)"(?: crossorigin)?>/g)].map(m => m[1]!))
    let css = ''
    for (const file of cssFiles || []) {
      css += await $fetch<string>(file)
    }

    // should not include inlined CSS in generated CSS files
    for (const style of inlinedCSS) {
      // TODO: remove 'ambient global' CSS from generated CSS file
      if (style === '--plugin:"plugin"') {
        expect.soft(css).toContain(style)
        continue
      }
      // webpack can hoist component level css up to a shared css file
      if (isWebpack && nonGlobalCSS.includes(style)) {
        expect.soft(css).toContain(normalizeStyle(style))
        continue
      }
      expect.soft(css).not.toContain(normalizeStyle(style))
    }

    // should include unloadable CSS in generated CSS file
    const unloadableCSS = [
      '--virtual:red',
      '--functional:"functional"',
      '--client-only:"client-only"',
    ]
    for (const style of unloadableCSS) {
      // TODO:
      if (isWebpack && style === '--virtual:red') {
        // this is not injected at all as webpack virtual modules are a bit more complex
        expect.soft(css).not.toContain(style)
        continue
      }
      expect.soft(css).toContain(style)
    }
  })

  it('does not load stylesheet for page styles', async () => {
    const html: string = await $fetch<string>('/styles')
    const cssFiles = html.match(/<link (?![^>]*\sdisabled[\s>])[^>]*href="[^"]*\.css"/g)
    expect(cssFiles?.length).toBeGreaterThan(0)
    if (isWebpack) {
      // TODO: use non-hash name for webpack css files in test fixture
      const stylesheets = cssFiles!.filter(m => m.includes('rel="stylesheet"'))
      expect(stylesheets).toHaveLength(2)
    } else {
      expect(cssFiles?.filter(m => m.includes('entry'))?.map(m => m.replace(/\.[^.]*\.css/, '.css'))).toMatchInlineSnapshot(`
        [
          "<link rel="stylesheet" href="/_nuxt/entry.css"",
        ]
      `)
    }
  })

  it('still downloads client-only styles', async () => {
    const page = await createPage()
    await page.goto(url('/styles'), { waitUntil: 'networkidle' })
    expect(await page.$eval('.client-only-css', e => getComputedStyle(e).color)).toBe('rgb(50, 50, 50)')

    await page.close()
  })

  it.skipIf(isWebpack)('does not fetch inlined stylesheets on hydration', async () => {
    const html = await $fetch<string>('/styles')
    const inlined = [...html.matchAll(/<link rel="stylesheet" href="([^"]+)" disabled>/g)].map(m => url(m[1]!))
    expect(inlined.length).toBeGreaterThan(0)

    const inlinedCss = await Promise.all(inlined.map(href => $fetch<string>(href)))
    expect(inlinedCss.some(css => css.includes('--postcss')), 'the page stylesheet should be inlined with a disabled link').toBe(true)

    const page = await createPage()
    const requests: string[] = []
    page.on('request', request => requests.push(request.url()))
    await page.goto(url('/styles'), { waitUntil: 'networkidle' })
    await page.waitForFunction(() => window.useNuxtApp?.() && !window.useNuxtApp!().isHydrating)
    expect(requests.filter(request => inlined.includes(request))).toEqual([])

    await page.close()
  })
})

describe.skipIf(!once)('server-only components', () => {
  it('should allow server-only components to set prerender hints', async () => {
    // @ts-expect-error ssssh! untyped secret property
    const publicDir = useTestContext().nuxt._nitro.options.output.publicDir
    expect(await readdir(join(publicDir, 'catchall', 'some', 'url', 'from', 'server-only', 'component')).catch(() => [])).toContain('_payload.json')
  })
})

describe.skipIf(isDev || isWindows)('prefetching', () => {
  it.skipIf(!oncePerBuild)('should prefetch components', async () => {
    await expectNoClientErrors('/prefetch/components')
  })

  it.skipIf(!oncePerBuild)('should prefetch server components', async () => {
    await expectNoClientErrors('/prefetch/server-components')
  })

  it.skipIf(!once)('should fetch deferred prefetch hints only once the app is ready', async () => {
    const html = await $fetch<string>('/')
    const deferred = html.match(/<template data-nuxt-prefetch>(.*?)<\/template>/s)?.[1] ?? ''
    const hints = [...deferred.matchAll(/ href="([^"]+)"/g)].map(m => m[1]!)
    expect(hints.length).toBeGreaterThan(0)

    const staticPage = await createPage(undefined, { javaScriptEnabled: false })
    const staticRequests: string[] = []
    staticPage.on('request', req => staticRequests.push(new URL(req.url()).pathname))
    await staticPage.goto(url('/'), { waitUntil: 'networkidle' })
    expect(staticRequests).toContain('/')
    expect(staticRequests.filter(path => hints.includes(path))).toEqual([])
    await staticPage.close()

    const page = await createPage('/')
    await page.waitForFunction(hints => hints.every(href => performance.getEntriesByName(new URL(href, location.href).href).length), hints)
    const timings = await page.evaluate(hints => ({
      entryLoaded: (performance.getEntriesByName(document.querySelector<HTMLScriptElement>('script[type="module"][src]')!.src)[0] as PerformanceResourceTiming).responseEnd,
      hintsStarted: Math.min(...hints.map(href => performance.getEntriesByName(new URL(href, location.href).href)[0]!.startTime)),
    }), hints)
    expect(timings.hintsStarted).toBeGreaterThanOrEqual(timings.entryLoaded)
    await page.close()
  })

  it.skipIf(!once)('should prefetch everything needed when NuxtLink is used', async () => {
    const { page, requests } = await renderPage()

    await gotoPath(page, '/prefetch')
    await page.waitForLoadState('networkidle')

    expect(requests.some(req => req.startsWith('/__nuxt_island/AsyncServerComponent'))).toBe(true)
    requests.length = 0
    await page.click('[href="/prefetch/server-components"]')
    await page.waitForLoadState('networkidle')

    expect(await page.innerHTML('#async-server-component-count')).toBe('34')

    expect(requests.some(req => req.startsWith('/__nuxt_island/AsyncServerComponent'))).toBe(false)
    await page.close()
  })

  it.skipIf(!once)('should preserve image preloads and downgrade other preload hints on link prefetch', async () => {
    const { page } = await renderPage()

    await gotoPath(page, '/prefetch')
    // The NuxtLink to /prefetch/server-components is in view, so visibility-based
    // prefetching should trigger loading its payload, which includes the
    // forwarded preload links registered via `useHead` on that page.
    await page.waitForFunction(
      () => document.head.querySelector('link[rel="preload"][as="image"][href$="/public.svg"]')
        && document.head.querySelector('link[rel="prefetch"][as="fetch"][href$="/prefetch-resource.txt"]'),
    )

    const hints = await page.evaluate(() => Array.from(document.head.querySelectorAll('link'))
      .filter(link => link.href.endsWith('/public.svg') || link.href.endsWith('/prefetch-resource.txt'))
      .map(link => ({
        as: link.as,
        fetchpriority: link.getAttribute('fetchpriority'),
        href: new URL(link.href).pathname,
        rel: link.rel,
      })))
    expect(hints).toContainEqual({
      as: 'image',
      fetchpriority: null,
      href: '/public.svg',
      rel: 'preload',
    })
    expect(hints).toContainEqual({
      as: 'fetch',
      fetchpriority: null,
      href: '/prefetch-resource.txt',
      rel: 'prefetch',
    })

    await page.close()
  })

  it.skipIf(!once)('should not forward hints for resources that could be arbitrarily large', async () => {
    const { page } = await renderPage()

    await gotoPath(page, '/prefetch')
    await page.waitForFunction(
      () => document.head.querySelector('link[href*="/hint-"]'),
    )

    expect(await page.evaluate(
      () => document.head.querySelectorAll('link[href$="/never-forwarded.mp4"]').length,
    )).toBe(0)

    await page.close()
  })

  it.skipIf(!once)('should forward a limited number of hints per prefetched route', async () => {
    const { page } = await renderPage()

    await gotoPath(page, '/prefetch')
    await page.waitForFunction(
      () => document.head.querySelector('link[href*="/hint-"]'),
    )
    await page.waitForLoadState('networkidle')

    expect(await page.evaluate(
      () => document.head.querySelectorAll('link[href*="/hint-"]').length,
    )).toBe(2)

    await page.close()
  })

  it.skipIf(!once)('should throttle forwarded hints and prioritise recently prefetched routes', async () => {
    const { page } = await renderPage('/prefetch/components')
    const pendingRequests: Route[] = []
    await page.route(/\/hint-[ab]\.svg\?route=/, (route) => {
      pendingRequests.push(route)
    })

    for (let route = 1; route <= 4; route++) {
      await page.evaluate(route => window.useNuxtApp!().hooks.callHook('link:prefetch', `/prefetch/hints/${route}`), route)
      await page.waitForFunction(
        route => document.head.querySelector(`link[href$="/hint-b.svg?route=${route}"]`),
        route,
      )
    }

    await expect.poll(() => pendingRequests.length).toBe(8)

    let releaseLatestPayload!: () => void
    const latestPayloadHeld = new Promise<void>((resolve) => { releaseLatestPayload = resolve })
    await page.route(/\/prefetch\/hints\/6\/_payload\.json/, async (route) => {
      await latestPayloadHeld
      await route.continue()
    })
    const earlierPayload = page.waitForResponse(response => response.url().includes('/prefetch/hints/5/_payload.json'))
    await page.evaluate(() => window.useNuxtApp!().hooks.callHook('link:prefetch', '/prefetch/hints/5'))
    await page.evaluate(() => window.useNuxtApp!().hooks.callHook('link:prefetch', '/prefetch/hints/6'))
    await earlierPayload
    await new Promise(resolve => setTimeout(resolve, 100))
    const latestPayload = page.waitForResponse(response => response.url().includes('/prefetch/hints/6/_payload.json'))
    releaseLatestPayload()
    await latestPayload
    await new Promise(resolve => setTimeout(resolve, 100))
    expect(pendingRequests).toHaveLength(8)
    expect(await page.locator('link[href*="?route=5"], link[href*="?route=6"]').count()).toBe(0)

    await pendingRequests.shift()!.continue()
    await expect.poll(() => pendingRequests.length).toBe(8)
    expect(pendingRequests.at(-1)!.request().url()).toMatch(/\/hint-a\.svg\?route=6$/)

    await page.close()
  })

  it.skipIf(!once)('should free hint slots when navigating to a route whose hints are in flight', async () => {
    const { page } = await renderPage('/prefetch/components')
    const pendingRequests: Route[] = []
    await page.route(/\/hint-[ab]\.svg\?route=/, (route) => {
      pendingRequests.push(route)
    })

    await page.evaluate(() => window.useNuxtApp!().hooks.callHook('link:prefetch', '/prefetch/hints/1'))
    await expect.poll(() => pendingRequests.length).toBe(2)

    await page.evaluate(() => (window.useNuxtApp!() as unknown as { $router: { push: (to: string) => void } }).$router.push('/prefetch/hints/1'))
    await page.waitForFunction(() => window.useNuxtApp!()._route.path === '/prefetch/hints/1')

    for (let route = 2; route <= 5; route++) {
      await page.evaluate(route => window.useNuxtApp!().hooks.callHook('link:prefetch', `/prefetch/hints/${route}`), route)
    }

    await expect.poll(() => pendingRequests.length).toBe(10)

    await page.close()
  })

  it.skipIf(!once)('should promote queued prefetch work for a link the user interacts with', async () => {
    const { page, requests } = await renderPage('/prefetch/ladder')
    const pendingRequests: Route[] = []
    await page.route(/\/hint-[ab]\.svg\?route=/, (route) => {
      pendingRequests.push(route)
    })

    for (let route = 1; route <= 4; route++) {
      await page.evaluate(route => window.useNuxtApp!().hooks.callHook('link:prefetch', `/prefetch/hints/${route}`), route)
    }
    await expect.poll(() => pendingRequests.length).toBe(8)

    const payloadRequested = (route: number) => requests.some(req => req.startsWith(`/prefetch/hints/${route}/_payload.json`))

    const payloadReceived = (route: number) => page.waitForResponse(response => response.url().includes(`/prefetch/hints/${route}/_payload.json`))

    const hoveredPayload = payloadReceived(5)
    await page.hover('#ladder-link')
    await expect.poll(() => payloadRequested(5)).toBe(true)

    const latestPayload = payloadReceived(6)
    await page.evaluate(() => window.useNuxtApp!().hooks.callHook('link:prefetch', '/prefetch/hints/6'))
    await expect.poll(() => payloadRequested(6)).toBe(true)
    await Promise.all([hoveredPayload, latestPayload])
    await new Promise(resolve => setTimeout(resolve, 100))

    await page.dispatchEvent('#ladder-link', 'pointerdown')

    await pendingRequests.shift()!.continue()
    await expect.poll(() => pendingRequests.length).toBe(8)
    expect(pendingRequests.at(-1)!.request().url()).toMatch(/\/hint-a\.svg\?route=5$/)

    await page.close()
  })

  it.skipIf(!once)('should bound concurrent island requests when prefetching an island-heavy payload', async () => {
    const { page } = await renderPage('/prefetch/components')
    const pendingRequests: Route[] = []
    await page.route(/\/__nuxt_island\/AsyncServerComponent/, (route) => {
      pendingRequests.push(route)
    })

    await page.evaluate(() => window.useNuxtApp!().hooks.callHook('link:prefetch', '/prefetch/many-islands'))

    await expect.poll(() => pendingRequests.length).toBe(4)
    await new Promise(resolve => setTimeout(resolve, 100))
    expect(pendingRequests).toHaveLength(4)

    await pendingRequests.shift()!.continue()
    await expect.poll(() => pendingRequests.length).toBe(4)

    await page.close()
  })

  it.skipIf(!once)('should evict forwarded resource hints for routes that are never visited', async () => {
    const { page } = await renderPage()

    await gotoPath(page, '/prefetch')
    await page.waitForFunction(
      () => Array.from(document.head.querySelectorAll('link'))
        .some(l => (l as HTMLLinkElement).href.endsWith('/public.svg')),
    )

    await page.evaluate(() => (window.useNuxtApp!() as unknown as { $router: { push: (to: string) => void } }).$router.push('/'))
    await page.waitForFunction(
      () => !Array.from(document.head.querySelectorAll('link'))
        .some(l => (l as HTMLLinkElement).href.endsWith('/public.svg') || (l as HTMLLinkElement).href.endsWith('/prefetch-resource.txt')),
    )

    await page.close()
  })

  it.skipIf(!oncePerBuild)('should not prefetch global components or other pages by default', async () => {
    const html = await $fetch<string>('/auth')
    expect(html).not.toMatch(/<link [^>]*\/_nuxt\/TestGlobal[^>]*\.js"/)
    expect(html).not.toMatch(/<link [^>]*\/_nuxt\/navigate-to[^>]*\.js"/)
  })
})

// TODO: make test less flakey on Windows
describe.runIf(isDev && oncePerEnv && (!isWindows || !isCI))('detecting invalid root nodes', () => {
  it.each(['1', '2', '3', '4'])('should detect invalid root nodes in pages (\'/invalid-root/%s\')', async (path) => {
    const { consoleLogs, page } = await renderPage(joinURL('/invalid-root', path))
    await page.waitForFunction(path => window.useNuxtApp?.()._route.fullPath === path, joinURL('/invalid-root', path))
    await expect.poll(() => consoleLogs.map(w => w.text).join('\n'))
      .toContain('does not have a single root node and will cause errors when navigating between routes')

    await page.close()
  })

  it.each(['fine'])('should not complain if there is no transition (%s)', async (path) => {
    const { consoleLogs, page } = await renderPage(joinURL('/invalid-root', path))
    await page.waitForFunction(path => window.useNuxtApp?.()._route.fullPath === path, joinURL('/invalid-root', path))

    const consoleLogsWarns = consoleLogs.filter(i => i.type === 'warning')
    expect(consoleLogsWarns.length).toEqual(0)

    await page.close()
  })
})

describe.skipIf(!once)('public directories', () => {
  it('should directly return public directory paths', async () => {
    const html = await $fetch<string>('/assets-custom')
    expect(html).toContain('"/public.svg"')
    expect(html).toContain('"/custom/file.svg"')
  })

  it('should serve non-ascii filename public assets', async () => {
    const chinese = await $fetch<string>('/测试.md')
    expect(chinese).toContain('中文')

    const japanese = await $fetch<string>('/日本語.txt')
    expect(japanese).toContain('日本語')

    const cyrillicJson = await $fetch('/каталог/файл.json')
    expect(cyrillicJson).toEqual({ lang: 'ru', text: 'Привет мир' })

    const greek = await $fetch<string>('/Ελληνικά.html')
    expect(greek).toContain('Ελληνικά')
  })
})

// nitro serves `publicAssets` via separate code paths in dev and built
describe.skipIf(!oncePerEnv)('nitro publicAssets dirs', () => {
  it('should serve assets from a relative `nitro.publicAssets` dir', async () => {
    const res = await fetch('/custom/file.svg')
    expect(res.status).toBe(200)
    expect(res.headers.get('content-type')).toContain('image/svg')
  })

  it('should serve assets from an aliased `nitro.publicAssets` dir', async () => {
    const res = await fetch('/aliased/file.svg')
    expect(res.status).toBe(200)
    expect(res.headers.get('content-type')).toContain('image/svg')
  })
})

describe.skipIf(!once)('non-ascii public asset files in output', () => {
  it('should exist in output directory with correct filenames', async () => {
    // @ts-expect-error ssssh! untyped secret property
    const publicDir = useTestContext().nuxt._nitro.options.output.publicDir

    expect(await readdir(publicDir)).toContain('测试.md')
    expect(await readdir(publicDir)).toContain('日本語.txt')
    expect(await readdir(publicDir)).toContain('Ελληνικά.html')

    const subdir = join(publicDir, 'каталог')
    expect(await readdir(subdir)).toContain('файл.json')
  })
})

describe.skipIf(!once)('app config', () => {
  it('should merge app config from layers, nuxt config and app.config', async () => {
    const html = await $fetch<string>('/app-config')

    const expectedAppConfig: Record<string, any> = {
      fromNuxtConfig: true,
      nested: {
        val: 2,
      },
      nuxt: {},
      fromLayer: true,
      userConfig: 123,
    }
    expect(html).toContain(JSON.stringify(expectedAppConfig))
  })
})

describe.runIf(isDev && oncePerBuild && !isWebpack)('vite plugins', () => {
  it('does not override vite plugins', async () => {
    expect(await $fetch<string>('/vite-plugin-without-path')).toBe('vite-plugin without path')
    expect(await $fetch<string>('/__nuxt-test')).toBe('vite-plugin with __nuxt prefix')
  })
  it('does not allow direct access to nuxt source folder', async () => {
    expect(await fetch('/app.config').then(r => r.status)).toBe(404)
  })
})

describe.skipIf(isWindows)('payload rendering', () => {
  it.skipIf(!oncePerEnv)('renders a payload', async () => {
    const payload = await $fetch<string>('/random/a/_payload.json', { responseType: 'text' })
    const data = parsePayloadFile(payload)
    expect(typeof data.prerenderedAt).toEqual('number')

    expect(data.data).toMatchObject({
      hey: {
        baz: 'qux',
        foo: 'bar',
      },
      rand_a: expect.arrayContaining([expect.anything()]),
    })
  })

  // TODO: looks like this test is flaky
  it.skipIf(!once)('does not fetch a prefetched payload', { retry: 3 }, async () => {
    const { page, requests } = await renderPage()

    await gotoPath(page, '/random/a')

    await page.waitForRequest(request => request.url().includes('/random/c/_payload.json'))
    expect(requests).not.toContainEqual(expect.stringContaining('/api/random'))
    expect(requests).not.toContainEqual(expect.stringContaining('/__nuxt_island'))

    await page.click('[href="/random/b"]')
    await page.waitForLoadState('networkidle')
    expect(requests).not.toContain('/api/random')
    expect(requests).not.toContainEqual(expect.stringContaining('/__nuxt_island'))
    expect(requests).toContainEqual(expect.stringContaining('/random/b/_payload.json'))

    await page.click('[href="/random/c"]')
    await page.waitForLoadState('networkidle')
    expect(requests).not.toContain('/api/random')
    expect(requests).not.toContainEqual(expect.stringContaining('/__nuxt_island'))

    await page.close()
  })

  it.skipIf(!once)('should not render payloads for non prerendered/cached routes', async () => {
    const res = await fetch('/_payload.json')
    expect(res.status).toBe(404)
  })

  it.skipIf(!once)('should not include server-component HTML in payload', async () => {
    const payload = await $fetch<string>('/prefetch/server-components/_payload.json', { responseType: 'text' })
    const entries = Object.entries(parsePayloadFile(payload))
    const [key, serializedComponent] = entries.find(([key]) => key.startsWith('AsyncServerComponent')) || []
    expect(serializedComponent).toEqual(key)
  })

  it.skipIf(!once).each(['isr', 'swr'])('should render payload for %s routes', async (route) => {
    const payload = await $fetch<string>(`/${route}/_payload.json`, { responseType: 'text' })
    expect(Array.isArray(parsePayloadFile(payload).data[`${route}-data`])).toBe(true)
  })

  it.skipIf(!oncePerManifest)('preserves query parameters in extracted payloads for cached routes', async () => {
    const { page, requests } = await renderPage('/payload-query?page=1')

    requests.length = 0
    const payloadRequestPromise = page.waitForRequest(request => request.url().includes('/payload-query/_payload.json'))
    await page.getByTestId('payload-query-next').click()
    await page.waitForURL(url('/payload-query?page=2'))

    const payloadRequest = await payloadRequestPromise
    const payloadURL = new URL(payloadRequest.url())
    expect.soft(payloadURL.searchParams.get('page')).toBe('2')
    expect(await page.locator('#payload-query').textContent()).toContain('2')

    requests.length = 0
    await page.getByTestId('payload-query-hash').click()
    await page.waitForURL(url('/payload-query?page=2#section'))
    expect(requests.filter(request => request.includes('/payload-query/_payload.json'))).toHaveLength(0)

    await page.close()

    const payload = await $fetch<string>('/payload-query/_payload.json?page=2', { responseType: 'text' })
    const data = parsePayloadFile(payload)
    expect(data.data['payload-query-2']).toEqual({ page: 2 })
    expect(data.data['payload-query-1']).toBeUndefined()
  })

  it.skipIf(!oncePerManifest)('does not refetch payloads on query-only navigation for prerendered routes', async () => {
    const { page, requests } = await renderPage('/random/a')

    requests.length = 0
    await page.evaluate(() => (window.useNuxtApp!() as unknown as { $router: { push: (to: string) => void } }).$router.push('/random/a?foo=bar'))
    await page.waitForURL(url('/random/a?foo=bar'))
    expect(requests.filter(request => request.includes('_payload.json'))).toHaveLength(0)

    await page.close()
  })

  // https://github.com/nuxt/nuxt/issues/34856
  it.skipIf(!once)('should render payload for SSR+SWR routes that opt out of a catch-all `ssr: false` rule', async () => {
    const payload = await $fetch<string>('/route-rules/swr-in-spa/_payload.json', { responseType: 'text' })
    const data = parsePayloadFile(payload)
    expect(data.data).toBeDefined()
    expect(data.data['swr-in-spa-data']).toEqual({ ok: true })
  })

  it.skipIf(!once)('should render payload for SSR routes that opt out of a cached catch-all `ssr: false` rule', async () => {
    const payload = await $fetch<string>('/catchall/cached-client-only/page/_payload.json', { responseType: 'text' })
    expect(parsePayloadFile(payload).data).toBeDefined()
  })

  it.skipIf(!once)('should prerender payload for SSR routes that opt out of a catch-all `ssr: false` rule', async () => {
    const payload = await $fetch<string>('/catchall/client-only/prerendered/_payload.json', { responseType: 'text' })
    expect(typeof parsePayloadFile(payload).prerenderedAt).toEqual('number')
  })

  it.skipIf(!oncePerBuild)('should resolve the app manifest on the server with the prerendered routes', async () => {
    const { script } = parseData(await $fetch<string>('/server-app-manifest'))
    const manifest = script.data['server-app-manifest']
    if (isDev) {
      expect(manifest).toEqual({ id: 'dev', prerendered: [] })
      return
    }
    expect(manifest.prerendered).toContain('/random/a')
    expect(await $fetch(`/_nuxt/builds/meta/${manifest.id}.json`)).toMatchObject(manifest)
  })

  it.skipIf(!once)('should apply the redirect, proxy and headers rules of a page to its payload url', async () => {
    for (const path of ['/payload-rules/redirect', '/payload-rules/redirect/_payload.json']) {
      const res = await fetch(path, { redirect: 'manual' })
      expect(res.status, path).toBe(307)
      expect(res.headers.get('location'), path).toBe('/')
    }
    for (const path of ['/payload-rules/proxy', '/payload-rules/proxy/_payload.json']) {
      expect(await $fetch<string>(path), path).toBe('Hello API')
    }
    for (const path of ['/payload-rules/headers', '/payload-rules/headers/_payload.json']) {
      const res = await fetch(path)
      expect(res.status, path).toBe(200)
      expect(res.headers.get('x-payload-rules'), path).toBe('applied')
      expect(await res.text(), path).toContain('payload-rules-headers')
    }
  })
})

describe.skipIf(!oncePerContext)('async context', () => {
  it(`should ${asyncContext ? '' : 'not '}be available`, async () => {
    expect(await $fetch<string>('/async-context')).toContain(`&quot;hasApp&quot;: ${asyncContext}`)
  })
})

describe.skipIf(isWindows || !once)('useAsyncData', () => {
  it.each(['single', 'double', 'promise-all'])('resolves requests (%s)', async (page) => {
    await expectNoClientErrors(`/useAsyncData/${page}`)
  })

  it('syncs refreshed requests', async () => {
    expect(await $fetch<string>('/useAsyncData/refresh')).toContain('Single')
  })

  it('data is null after navigation when immediate false', async () => {
    const defaultValue = 'undefined'

    const { page } = await renderPage('/useAsyncData/immediate-remove-unmounted')
    expect(await page.locator('#immediate-data').getByText(defaultValue).textContent()).toBe(defaultValue)

    await page.click('#execute-btn')
    expect(await page.locator('#immediate-data').getByText(',').textContent()).not.toContain(defaultValue)

    await page.click('#to-index')
    await page.waitForFunction(() => window.useNuxtApp?.()._route.fullPath === '/')

    await page.click('#to-immediate-remove-unmounted')
    await page.waitForFunction(() => window.useNuxtApp?.()._route.fullPath === '/useAsyncData/immediate-remove-unmounted')
    expect(await page.locator('#immediate-data').getByText(defaultValue).textContent()).toBe(defaultValue)

    await page.click('#execute-btn')
    expect(await page.locator('#immediate-data').getByText(',').textContent()).not.toContain(defaultValue)

    await page.close()
  })
  it('works with useId', async () => {
    const html = await $fetch<string>('/useAsyncData/use-id')
    expect(html).toContain('<div>v-0-0-0</div> v-0-0</div>')
    await expectNoClientErrors('/useAsyncData/use-id')
  })
})

describe.runIf(isDev && oncePerBuild)('component testing', () => {
  it('should work', async () => {
    const comp1 = await $fetchComponent('app/components/Counter.vue', { multiplier: 2 })
    expect(comp1).toContain('12 x 2 = 24')

    const comp2 = await $fetchComponent('app/components/Counter.vue', { multiplier: 4 })
    expect(comp2).toContain('12 x 4 = 48')
  })
})

describe.skipIf(!once)('teleports', () => {
  it('should append teleports to body', async () => {
    const html = await $fetch<string>('/teleport')

    expect(html).toContain('<div>Teleport</div><!--teleport anchor--><div id="__nuxt">')
    expect(html).toContain('<div><!--teleport start--><!--teleport end--><h1>Normal content</h1></div>')
  })
  it('should render teleports to app teleports element', async () => {
    const html = await $fetch<string>('/nuxt-teleport')

    expect(html).toContain('<div><!--teleport start--><!--teleport end--><h1>Normal content</h1></div></div><!--]--></div><span id="nuxt-teleport"><!--teleport start anchor--><div>Nuxt Teleport</div><!--teleport anchor--></span><script')
  })
})

describe.skipIf(!oncePerBuild)('experimental', () => {
  it('decorators support works', async () => {
    const html = await $fetch('/experimental/decorators')
    expect(html).toContain('decorated-decorated-<span>decorated</span>-decorated')
    await expectNoClientErrors('/experimental/decorators')
  })

  it('Node.js compatibility for client-side', async () => {
    const { page } = await renderPage('/experimental/node-compat')
    await page.locator('body').getByText('Nuxt is Awesome!').waitFor()
    expect(await page.innerHTML('body')).toContain('CWD: [available]')
    await page.close()
  }, 40_000)
})

describe.skipIf(!componentProjects)('components registered by modules', () => {
  it.each([
    ['/import-components', ['default-comp-all', 'default-comp-server', 'named-comp-all', 'named-comp-server']],
    ['/lazy-import-components', ['lazy-named-comp-all', 'lazy-named-comp-server']],
  ])('renders components with each mode on %s', async (path, contents) => {
    const html = await $fetch<string>(path)
    for (const content of contents) {
      expect(html).toContain(content)
    }
  })
})

describe.skipIf(!once)('nuxt-time', () => {
  it('ssr', async () => {
    const html = await $fetch<string>('/components/nuxt-time')
    const snap = html.match(/<time[^>]*data-testid="fixed"[^>]*>[^<]*<\/time>/)?.[0].replace(/ data-prehydrate-id="[^"]*"/g, '')
    expect(snap).toContain(
      '<time data-month="long" data-day="numeric" data-relative="false" data-title="false" datetime="2023-02-11T08:24:08.396Z" data-testid="fixed">',
    )
  })

  it('injects one script', async () => {
    const html = await $fetch<string>('/components/nuxt-time')
    expect(html.match(/document\.querySelectorAll/g)).toHaveLength(1)
  })
})

describe.skipIf(!oncePerEnv)('scroll restoration', () => {
  async function scrollTo (page: Page, top: number) {
    await page.evaluate(top => window.scrollTo(0, top), top)
    await page.waitForFunction(top => window.scrollY === top, top)
  }

  async function waitForRoute (page: Page, path: string) {
    await page.waitForFunction(path => window.useNuxtApp?.()._route.fullPath === path && !window.useNuxtApp?.().isHydrating, path)
  }

  async function expectScrollY (page: Page, top: number) {
    await expect.poll(() => page.evaluate(() => window.scrollY)).toBe(top)
    // the position must stay after the page settles
    await page.waitForTimeout(300)
    expect(await page.evaluate(() => window.scrollY)).toBe(top)
  }

  /** Navigates and waits for the scroll to the top of the new page, which happens after the route changes. */
  async function clickLink (page: Page, name: string, path: string) {
    await page.getByRole('link', { name }).click()
    await waitForRoute(page, path)
    await expectScrollY(page, 0)
  }

  it('restores the position when navigating back and forward', async () => {
    const { page } = await renderPage('/scroll')
    await scrollTo(page, 1000)
    await clickLink(page, 'to other', '/scroll/other')
    await scrollTo(page, 500)

    await page.goBack()
    await waitForRoute(page, '/scroll')
    await expectScrollY(page, 1000)

    await page.goForward()
    await waitForRoute(page, '/scroll/other')
    await expectScrollY(page, 500)
    await page.close()
  })

  it('restores the position when reloading the initial page', async () => {
    const { page } = await renderPage('/scroll')
    await scrollTo(page, 1000)
    await page.reload()
    await waitForRoute(page, '/scroll')
    await expectScrollY(page, 1000)
    await page.close()
  })

  it('restores the positions when reloading after a client-side navigation', async () => {
    const { page } = await renderPage('/scroll')
    await scrollTo(page, 1000)
    await clickLink(page, 'to other', '/scroll/other')
    await scrollTo(page, 500)

    await page.reload()
    await waitForRoute(page, '/scroll/other')
    await expectScrollY(page, 500)

    await page.goBack()
    await waitForRoute(page, '/scroll')
    await expectScrollY(page, 1000)
    await page.close()
  })
})
