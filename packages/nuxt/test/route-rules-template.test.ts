import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { fileURLToPath } from 'node:url'
import { join, normalize } from 'pathe'
import { withoutTrailingSlash } from 'ufo'
import { describe, expect, it, vi } from 'vitest'
import { pageDiagnostics } from '@nuxt/kit/internal'
import { createMemoryHistory, createRouter } from 'vue-router'
import type { Nuxt, RouterConfigSerializable } from '@nuxt/schema'
import { captureConsole } from '../../../test/capture-console.ts'
import { loadNuxt } from '../src/index.ts'
import { routeRulesTemplate } from '../src/core/templates.ts'
import type { NuxtPage } from '../schema.ts'

const pagesFixtureDir = withoutTrailingSlash(normalize(fileURLToPath(new URL('./pages-fixture', import.meta.url))))

async function getRouteRulesTemplate (sensitive: boolean, baseURL?: string, routeRules: Record<string, any> = { '/admin/**': { prerender: true }, '/protected/**': { redirect: '/login' } }, serverBuilder?: string) {
  const nuxt = await loadNuxt({
    cwd: pagesFixtureDir,
    ready: true,
    overrides: {
      router: { options: { caseSensitive: sensitive } },
      ...baseURL ? { app: { baseURL } } : {},
      ...serverBuilder ? { server: { builder: serverBuilder } } : {},
      routeRules,
    },
  })
  try {
    return await routeRulesTemplate.getContents!({ nuxt, app: undefined!, options: routeRulesTemplate.options! })
  } finally {
    await nuxt.close()
  }
}

/** The template for `routeRules`, as the server builder has recorded `payloadRouteRuleKeys` as generated. */
function getRouteRulesTemplateWithGeneratedKeys (routeRules: Record<string, any>, payloadRouteRuleKeys: string[] = []) {
  const nuxt = {
    options: { app: { baseURL: '/' }, router: { options: { caseSensitive: false } }, routeRules, _payloadRouteRuleKeys: payloadRouteRuleKeys },
  } as unknown as Nuxt
  return routeRulesTemplate.getContents!({ nuxt, app: undefined!, options: routeRulesTemplate.options! })
}

describe('route rules template', () => {
  it('matches with the build-time `sensitive` setting', async () => {
    for (const sensitive of [true, false]) {
      const contents = await getRouteRulesTemplate(sensitive)
      expect(contents).not.toContain('router.options.mjs')
      expect(contents.includes('foldRouteCase')).toBe(!sensitive)
      const matcher = await evaluateMatcher(contents)
      expect(matcher('/protected/secret')).toMatchObject({ redirect: '/login' })
      expect(matcher('/Protected/secret').redirect).toBe(sensitive ? undefined : '/login')
    }
  })

  it('emits a constant when only a catch-all rule applies', async () => {
    expect(await getRouteRulesTemplate(false, undefined, {})).toBe('export const hasRedirects = false\nexport default () => ({ssr: true})')
    expect(await getRouteRulesTemplate(false, undefined, { '/**': { appLayout: 'a' }, 'GET /**': { appLayout: 'b' }, 'POST /admin/**': { ssr: false } }))
      .toBe('export const hasRedirects = false\nexport default () => ({ssr: true,appLayout: "b"})')
  })

  it('reports whether any rule redirects', async () => {
    expect(await getRouteRulesTemplate(false, undefined, { '/admin/**': { prerender: true } })).toContain('export const hasRedirects = false')
    expect(await getRouteRulesTemplate(false, undefined, { '/admin/**': { redirect: '/login' } })).toContain('export const hasRedirects = true')
    expect(await getRouteRulesTemplate(false, undefined, { '/**': { redirect: '/login' } })).toContain('export const hasRedirects = true')
  })

  it('merges `appMiddleware` names from overlapping catch-all rules without a nitro server', async () => {
    for (const routeRules of [
      { '/**': { appMiddleware: 'auth' }, 'GET /**': { appMiddleware: 'log' } },
      { '/**': { appMiddleware: 'auth' }, 'GET /**': { appMiddleware: ['log'] } },
      { '/**': { appMiddleware: 'auth' }, 'GET /**': { appMiddleware: 'log' }, '/x': { appMiddleware: 'x' } },
    ]) {
      const matcher = await evaluateMatcher(await getRouteRulesTemplate(true, undefined, routeRules, 'vite'))
      expect(matcher('/secret').appMiddleware, JSON.stringify(routeRules)).toEqual({ auth: true, log: true })
    }
  })

  it('leaves rules without client-side options out of the matcher', async () => {
    const contents = await getRouteRulesTemplate(true, undefined, { '/headers/**': { headers: { 'x-test': '1' } }, '/__nuxt_error': { cache: false } })
    expect(contents).toBe(await getRouteRulesTemplate(true, undefined, {}))
  })

  it('leaves generated payload rules out of the matcher', async () => {
    expect(await getRouteRulesTemplateWithGeneratedKeys({ '/spa': { ssr: false }, '/spa/_payload.json': { ssr: true } }, ['/spa/_payload.json']))
      .toBe(await getRouteRulesTemplateWithGeneratedKeys({ '/spa': { ssr: false } }))
  })

  it('keeps the rules of a page whose path ends in `/_payload.js`', async () => {
    const matcher = await evaluateMatcher(await getRouteRulesTemplateWithGeneratedKeys({
      '/download/_payload.js': { ssr: false },
      '/layout/_payload.js': { appLayout: 'special' },
    }))
    expect(matcher('/download/_payload.js').ssr).toBe(false)
    expect(matcher('/layout/_payload.js').appLayout).toBe('special')
  })

  it('keeps a rule authored for a payload URL the generation did not touch', async () => {
    const matcher = await evaluateMatcher(await getRouteRulesTemplateWithGeneratedKeys({
      '/legacy/_payload.json': { redirect: '/new' },
    }, ['/legacy/second/_payload.json']))
    expect(matcher('/legacy/_payload.json').redirect).toBe('/new')
  })

  it('matches base-relative paths when app.baseURL is set', async () => {
    const matcher = await evaluateMatcher(await getRouteRulesTemplate(false, '/sub/'))
    expect(matcher('/protected/secret')).toMatchObject({ redirect: '/login' })
    expect(matcher('/sub/protected/secret')).not.toHaveProperty('redirect')
  })

  it('accepts `appMiddleware` as a name or a list of names', async () => {
    const contents = await getRouteRulesTemplate(false, undefined, {
      '/string': { appMiddleware: 'auth' },
      '/array': { appMiddleware: ['auth', 'admin'] },
      '/object': { appMiddleware: { auth: false } },
    })
    const matcher = await evaluateMatcher(contents)
    expect(matcher('/string').appMiddleware).toEqual({ auth: true })
    expect(matcher('/array').appMiddleware).toEqual({ auth: true, admin: true })
    expect(matcher('/object').appMiddleware).toEqual({ auth: false })
  })

  it('applies method-scoped rules that match a page request', async () => {
    const contents = await getRouteRulesTemplate(false, undefined, {
      '/admin/**': { appMiddleware: 'auth' },
      'GET /admin/**': { appMiddleware: 'admin', ssr: false },
      'get /lower/**': { ssr: false },
      'POST /admin/**': { ssr: true, appMiddleware: { auth: false } },
      'HEAD /admin/**': { noScripts: true },
    })
    const matcher = await evaluateMatcher(contents)
    expect(matcher('/admin/users')).toEqual({ appMiddleware: { auth: true, admin: true }, ssr: false })
    expect(matcher('/lower/page')).toEqual({ ssr: false })
  })

  it('applies `appMiddleware` to every path a case-insensitive page route matches', async () => {
    const routes = ['/σίγμα', '/окно', '/контакты']
    const matcher = await evaluateMatcher(await getRouteRulesTemplate(false, undefined, Object.fromEntries(routes.map(route => [route, { appMiddleware: 'auth' }]))))
    const router = createRouter({ history: createMemoryHistory(), routes: routes.map(path => ({ path, component: {} })), sensitive: false })
    for (const path of ['/ςίγμα', '/ΣΊΓΜΑ', '/ᲂкно', '/ОКНО', '/кᲂнᲄакᲅы', '/КОНТАКТЫ']) {
      const to = router.resolve(path)
      expect(to.matched, path).toHaveLength(1)
      expect(matcher(to.path).appMiddleware, path).toEqual({ auth: true })
      expect(matcher(encodeURI(path)).appMiddleware, path).toEqual({ auth: true })
    }
  })

  it('folds a non-ASCII rule key against any request casing or encoding when case-insensitive', async () => {
    const matcher = await evaluateMatcher(await getRouteRulesTemplate(false, undefined, { '/cafÉ': { redirect: '/target' } }))
    for (const path of ['/cafÉ', '/café', `/caf${encodeURIComponent('É')}`, `/caf${encodeURIComponent('é')}`]) {
      expect(matcher(path).redirect, path).toBe('/target')
    }
  })

  it('applies `appMiddleware` from rules with regex constraints when case-insensitive', async () => {
    const matcher = await evaluateMatcher(await getRouteRulesTemplate(false, undefined, {
      '/blog/:slug(cafe|tea)': { appMiddleware: 'auth' },
      '/Z/:role(admin|[a-z]\\d)': { appMiddleware: 'admin' },
      '/Range/:id([A-Za-z_]+)': { appMiddleware: 'range' },
    }))
    expect(matcher('/blog/cafe').appMiddleware).toEqual({ auth: true })
    expect(matcher('/Blog/TEA').appMiddleware).toEqual({ auth: true })
    expect(matcher('/blog/caf%C3%A9').appMiddleware).toBeUndefined()
    expect(matcher('/z/Admin').appMiddleware).toEqual({ admin: true })
    expect(matcher('/z/A1').appMiddleware).toEqual({ admin: true })
    expect(matcher('/z/AB').appMiddleware).toBeUndefined()
    expect(matcher('/range/ABC').appMiddleware).toEqual({ range: true })
    expect(matcher('/RANGE/_').appMiddleware).toEqual({ range: true })
    expect(matcher('/range/123').appMiddleware).toBeUndefined()
  })

  it('rejects regex constraints that depend on letter case when case-insensitive', async () => {
    const logs = captureConsole()
    try {
      await expect(getRouteRulesTemplate(false, undefined, { '/upper/:id([A-Z]+)': { appMiddleware: 'auth' } })).rejects.toThrow('depends on letter case (`[A-Z]`)')
      await expect(getRouteRulesTemplate(false, undefined, { '/upper/:id([A-Z]+)': { headers: { 'x-test': '1' } } })).resolves.toBeTypeOf('string')
      const matcher = await evaluateMatcher(await getRouteRulesTemplate(true, undefined, { '/upper/:id([A-Z]+)': { appMiddleware: 'auth' } }))
      expect(matcher('/upper/ABC').appMiddleware).toEqual({ auth: true })
      expect(matcher('/upper/abc').appMiddleware).toBeUndefined()
    } finally {
      logs.restore()
    }
    logs.expectDiagnostics('NUXT_B4022')
  })

  it('rejects regex constraints that depend on percent-encoding', async () => {
    const logs = captureConsole()
    try {
      for (const sensitive of [true, false]) {
        await expect(getRouteRulesTemplate(sensitive, undefined, { '/accent/:id([é])': { appMiddleware: 'auth' } })).rejects.toThrow('depends on percent-encoding (`[é]`)')
        await expect(getRouteRulesTemplate(sensitive, undefined, { '/sigma/:id([a-zς]+)': { appMiddleware: 'auth' } })).rejects.toThrow('depends on percent-encoding (`[a-zς]`)')
        await expect(getRouteRulesTemplate(sensitive, undefined, { '/any/:id(.)': { headers: { 'x-test': '1' } } })).rejects.toThrow('depends on percent-encoding (`.`)')
        await expect(getRouteRulesTemplate(sensitive, undefined, { '/é:slug(\\bfoo)': { appMiddleware: 'auth' } })).rejects.toThrow('depends on percent-encoding (`\\b`)')
        await expect(getRouteRulesTemplate(sensitive, undefined, { '/é-:slug(foo\\B)': { appMiddleware: 'auth' } })).rejects.toThrow('depends on percent-encoding (`\\B`)')
      }
    } finally {
      logs.restore()
    }
    logs.expectDiagnostics(Array(10).fill('NUXT_B4026'))
  })

  it('applies `appMiddleware` from rules with regex constraints read from the config', async () => {
    const nuxt = {
      options: {
        app: { baseURL: '/' },
        router: { options: {} },
        routeRules: { '/blog/:slug(cafe)': { appMiddleware: 'auth' } },
      },
    } as unknown as Nuxt
    const matcher = await evaluateMatcher(await routeRulesTemplate.getContents!({ nuxt, app: undefined!, options: routeRulesTemplate.options! }))
    expect(matcher('/blog/cafe').appMiddleware).toEqual({ auth: true })
  })

  it.each(['nitro', 'vite'])('keeps `appMiddleware` that any reading of a path enables with the %s server builder', async (serverBuilder) => {
    for (const enabled of [{ auth: true }, 'auth', ['auth']]) {
      const matcher = await evaluateMatcher(await getRouteRulesTemplate(false, undefined, {
        '/en/:page': { appMiddleware: { auth: false } },
        '/:locale/admin/**': { appMiddleware: enabled },
        '/admin/**': { appMiddleware: enabled },
        '/admin/login': { appMiddleware: { auth: false } },
      }, serverBuilder))
      for (const path of ['/en/admin%2Fusers', '/en/admin%2fusers', '/en/admin/users', '/admin/users']) {
        expect(matcher(path).appMiddleware, `${JSON.stringify(enabled)} ${path}`).toEqual({ auth: true })
      }
      for (const path of ['/en/admin', '/admin/login', '/admin%2Flogin', '//admin/login']) {
        expect(matcher(path).appMiddleware, `${JSON.stringify(enabled)} ${path}`).toEqual({ auth: false })
      }
    }
  })
})

async function evaluateMatcher (contents: string) {
  const { defu } = await import('defu')
  return new Function('defu', contents.replace(/^import \{ defu \} from .*$/m, '').replace(/^export const hasRedirects = .*$/m, '').replace('export default', 'return'))(defu) as (path: string) => Record<string, any>
}

describe('wildcard route rule redirects', () => {
  it('moves the tail of the path onto the target', async () => {
    const matcher = await evaluateMatcher(await getRouteRulesTemplate(true, undefined, {
      '/old/**': { redirect: '/new/**' },
      '/old/kept': { redirect: '/kept' },
      '/old/sub/**': { redirect: { to: '/sub/**', status: 301 } },
      '/query/**': { redirect: '/new?path=**' },
      '/param/:id/**': { redirect: '/new/**' },
      '/café/**': { redirect: '/new/**' },
      '/exact': { redirect: '/new/**' },
    }))
    expect(matcher('/old/A/b').redirect).toBe('/new/A/b')
    expect(matcher('/old').redirect).toBe('/new')
    expect(matcher('/%6Fld/A/b').redirect).toBe('/new/A/b')
    expect(matcher('/old/kept').redirect).toBe('/kept')
    expect(matcher('/old/sub/A/b').redirect).toBe('/sub/A/b')
    expect(matcher('/query/A/b').redirect).toBe('/new?path=A/b')
    expect(matcher('/param/Some-ID/A/b').redirect).toBe('/new/A/b')
    expect(matcher('/caf%C3%A9/A/b').redirect).toBe('/new/A/b')
    expect(matcher('/exact').redirect).toBe('/new/exact')
    for (const path of ['//old/A/b', '/old//A/b', '/%2Fold/A/b', '/old%2FA/b']) {
      expect(matcher(path).redirect, path).toBe('/new/A/b')
    }
    expect(matcher('/old%2F%2FA%2Fb').redirect).toBe('/new/A%2Fb')
    expect(matcher('//old/sub/A').redirect).toBe('/sub/A')
  })

  it('moves the tail of the path onto the target from a lone catch-all rule', async () => {
    const matcher = await evaluateMatcher(await getRouteRulesTemplate(true, undefined, { '/**': { redirect: '/new/**' } }))
    expect(matcher('/A/b').redirect).toBe('/new/A/b')
    expect(matcher('/').redirect).toBe('/new')
  })

  it('keeps the target on its origin when the tail starts with separators', async () => {
    const matcher = await evaluateMatcher(await getRouteRulesTemplate(false, undefined, { '/old/**': { redirect: '/**' } }))
    for (const tail of ['//evil.com', '///evil.com', '/\\evil.com', '/%2F%2Fevil.com', '/%5C%5Cevil.com', '/%252F%252Fevil.com']) {
      expect(matcher(`/old${tail}`).redirect, tail).toBe('/evil.com')
      expect(matcher(`/OLD${tail}`).redirect, tail).toBe('/evil.com')
    }
    const catchAll = await evaluateMatcher(await getRouteRulesTemplate(true, undefined, { '/**': { redirect: '/**' } }))
    expect(catchAll('//evil.com').redirect).toBe('/evil.com')
  })

  it('encodes a tail in the query of the target', async () => {
    const matcher = await evaluateMatcher(await getRouteRulesTemplate(true, undefined, {
      '/query/**': { redirect: '/new?to=**' },
      '/hash/**': { redirect: '/new#**' },
      '/literal/**': { redirect: '/new/**/x' },
    }))
    expect(matcher('/query/a&admin=1').redirect).toBe('/new?to=a%26admin%3D1')
    expect(matcher('/hash/a').redirect).toBe('/new#a')
    expect(matcher('/literal/$&').redirect).toBe('/new/$&/x')
  })

  it('keeps the casing of the tail when the base matches in another casing', async () => {
    for (const sensitive of [true, false]) {
      const matcher = await evaluateMatcher(await getRouteRulesTemplate(sensitive, '/App/', { '/Old/**': { redirect: '/new/**' } }))
      expect(matcher('/Old/A/b').redirect).toBe('/new/A/b')
      expect(matcher('/OLD/A/b').redirect).toBe(sensitive ? undefined : '/new/A/b')
      expect(matcher('/old/A/b').redirect).toBe(sensitive ? undefined : '/new/A/b')
    }
  })
})

describe('route rule redirects', () => {
  it('adds routes for redirects that apply to a page request', async () => {
    const nuxt = await loadNuxt({
      cwd: pagesFixtureDir,
      ready: true,
      overrides: {
        routeRules: {
          '/old/**': { redirect: '/new' },
          'GET /moved': { redirect: '/new' },
          '/kept': { redirect: '/new' },
          'GET /kept': { redirect: false },
          'POST /submit': { redirect: '/new' },
        },
      },
    })
    try {
      const pages: NuxtPage[] = []
      await nuxt.callHook('pages:extend', pages)
      expect(pages.map(page => page.path)).toEqual(['/old/:pathMatch(.*)', '/moved'])
    } finally {
      await nuxt.close()
    }
  })

  it('adds no route for a redirect the payload generation added', async () => {
    const nuxt = await loadNuxt({
      cwd: pagesFixtureDir,
      ready: true,
      overrides: {
        routeRules: {
          '/moved': { redirect: '/new' },
          // as `setupPayloadRouteRules` adds them for a route with its own redirect
          '/moved/_payload.json': { ssr: true, redirect: '/new' },
          '/legacy/_payload.json': { redirect: '/new' },
        },
      },
    })
    nuxt.options._payloadRouteRuleKeys = ['/moved/_payload.json']
    try {
      const pages: NuxtPage[] = []
      await nuxt.callHook('pages:extend', pages)
      expect(pages.map(page => page.path)).toEqual(['/moved', '/legacy/_payload.json'])
    } finally {
      await nuxt.close()
    }
  })
})

describe('router options template', () => {
  async function getRouterOptionsTemplate (code: string, routerOptions: RouterConfigSerializable & Record<string, unknown> = {}) {
    const dir = await mkdtemp(join(tmpdir(), 'nuxt-router-options-'))
    const file = join(dir, 'router.options.ts')
    await writeFile(file, code)
    const nuxt = await loadNuxt({
      cwd: pagesFixtureDir,
      ready: true,
      overrides: {
        router: { options: { caseSensitive: true, ...routerOptions } },
        hooks: { 'pages:routerOptions' ({ files }) { files.push({ path: file }) } },
      },
    }).catch(async (error) => {
      await rm(dir, { recursive: true, force: true })
      throw error
    })
    try {
      const template = nuxt.options.build.templates.find(t => t.filename === 'router.options.mjs')!
      return await template.getContents!({ nuxt, app: undefined!, options: template.options })
    } finally {
      await nuxt.close()
      await rm(dir, { recursive: true, force: true })
    }
  }

  it.each([
    ['caseSensitive', 'NUXT_B4023'],
    ['trailingSlash', 'NUXT_B4023'],
  ])('rejects router options files that set `%s`', async (option, code) => {
    const logs = captureConsole()
    try {
      await expect(getRouterOptionsTemplate(`export default { ${option}: false }`)).rejects.toThrow(`sets \`${option}\``)
    } finally {
      logs.restore()
    }
    logs.expectDiagnostics(code)
  })

  it('rejects options the router does not support', async () => {
    await expect(getRouterOptionsTemplate('export default { routes: () => [] }')).rejects.toMatchObject({ code: 'NUXT_B4041' })
    await expect(getRouterOptionsTemplate('export default { stringifyQuery: () => \'\' }')).rejects.toMatchObject({ code: 'NUXT_B4041' })
    await expect(getRouterOptionsTemplate('export default {}', { strict: true })).rejects.toMatchObject({ code: 'NUXT_B4041' })
    await expect(getRouterOptionsTemplate('export default {}', { sensitive: false })).rejects.toMatchObject({ code: 'NUXT_B4041' })
  })

  it('sets `caseSensitive` only once', async () => {
    const contents = await getRouterOptionsTemplate('export default {}')
    expect(contents.match(/\bcaseSensitive\b/g)).toHaveLength(1)
  })

  it('removes scroll restoration from the bundle with `scrollRestoration: false` in the config', async () => {
    const contents = await getRouterOptionsTemplate('export default { scrollRestoration: { key: to => to.path } }', { scrollRestoration: false })
    expect(contents).toContain('export const scrollRestoration = false\n')
  })

  it('reads `scrollRestoration` and `scrollBehavior` of router options files at runtime', async () => {
    const contents = await getRouterOptionsTemplate('export default { scrollRestoration: false }')
    expect(contents).toContain('export const scrollRestoration = routerOptions.scrollRestoration !== false && !routerOptions.scrollBehavior')
  })

  it.each([
    ['a router options file', 'export default { scrollBehaviorType: \'smooth\' }', {}],
    ['the config', 'export default {}', { scrollBehaviorType: 'smooth' as const }],
  ])('warns when %s sets `scrollBehaviorType`', async (_, code, routerOptions) => {
    const warn = vi.spyOn(pageDiagnostics, 'NUXT_B4040').mockReturnValue(undefined as never)
    try {
      await getRouterOptionsTemplate(code, routerOptions)
      expect(warn).toHaveBeenCalledOnce()
    } finally {
      warn.mockRestore()
    }
  })
})
