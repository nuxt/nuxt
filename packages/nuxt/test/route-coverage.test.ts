import { fileURLToPath } from 'node:url'
import { normalize } from 'pathe'
import { withoutTrailingSlash } from 'ufo'
import { describe, expect, it } from 'vitest'
import type { Nitro, RouteRuleConfig } from 'nitro/types'
import type { NitroInstance, NuxtPage } from 'nuxt/schema'

import { getRouteRulesMatching } from '@nuxt/kit/internal'
import type { RouteRulesMatching } from '@nuxt/kit/internal'
import { loadNuxt } from '../src/index.ts'
import { markPagesCoveredByRouteRule } from '../src/pages/route-coverage.ts'

function createNitro (rules: Record<string, RouteRuleConfig>) {
  const routes = Object.entries(rules).map(([route, data]) => ({ route, method: '', data }))
  return {
    routing: { routeRules: { routes } },
  } as unknown as Nitro
}

function isCovered (nitro: Nitro, pages: NuxtPage[], matching = getRouteRulesMatching(undefined)) {
  const marks = new Map<string, boolean>()
  markPagesCoveredByRouteRule(pages, nitro, {
    matching,
    isCovered: rules => rules.ssr === false,
    mark: (_page, covered, resolvedPath) => { marks.set(resolvedPath, covered) },
  })
  return marks
}

const pagesFixtureDir = withoutTrailingSlash(normalize(fileURLToPath(new URL('./pages-fixture', import.meta.url))))

describe('markPagesCoveredByRouteRule', () => {
  it.each([
    '/blog/:category()/:slug()',
    '/blog/:slug()/edit',
    '/blog/:slug(.*)*',
  ])('should not cover %s with a single-segment param', (path) => {
    const nitro = createNitro({ '/blog/:x': { ssr: false } })
    expect(isCovered(nitro, [{ path, file: 'blog.vue' }]).get(path)).toBe(false)
  })

  it('should preserve the static suffix when probing a dynamic page', () => {
    const nitro = createNitro({ '/blog/:x/edit': { ssr: false } })
    const path = '/blog/:slug()/edit'
    expect(isCovered(nitro, [{ path, file: 'edit.vue' }]).get(path)).toBe(true)
  })

  it('should check beyond the deepest fixed-length rule for a catch-all page', () => {
    const nitro = createNitro({
      '/blog': { ssr: false },
      '/blog/:x': { ssr: false },
      '/blog/:x/:y': { ssr: false },
    })
    const path = '/blog/:slug(.*)*'
    expect(isCovered(nitro, [{ path, file: 'blog.vue' }]).get(path)).toBe(false)
  })

  it('should check the base of a catch-all exception even when a param covers its children', () => {
    const nitro = createNitro({
      '/**': { ssr: false },
      '/a/**': { ssr: true },
      '/a/:x': { ssr: false },
    })
    const path = '/:slug(.*)*'
    expect(isCovered(nitro, [{ path, file: 'slug.vue' }]).get(path)).toBe(false)
  })

  it.each(['/*/ssr', '/:section/render'])('should check %s for exceptions under a static prefix', (route) => {
    const nitro = createNitro({ '/**': { ssr: false }, [route]: { ssr: true } })
    const path = '/blog/:slug()'
    expect(isCovered(nitro, [{ path, file: 'blog.vue' }]).get(path)).toBe(false)
  })

  it('should resolve overlapping rules under the page prefix', () => {
    const nitro = createNitro({
      '/blog/**': { ssr: false },
      '/:section/dashboard': { headers: { 'x-test': '1' } },
    })
    const path = '/blog/:slug()'
    expect(isCovered(nitro, [{ path, file: 'blog.vue' }]).get(path)).toBe(true)
  })

  it.each([
    ['/blog/:x?/edit', '/blog/:slug()'],
    ['/blog/:x+/edit', '/blog/:category()/:slug()/:action()'],
  ])('should account for variable-length exceptions such as %s', (route, path) => {
    const nitro = createNitro({ '/**': { ssr: false }, [route]: { ssr: true } })
    expect(isCovered(nitro, [{ path, file: 'blog.vue' }]).get(path)).toBe(false)
  })

  it.each([
    ['/docs/:category()/:slug()', { '/docs/:x': { noScripts: true } }],
    ['/docs/:slug(.*)*', { '/docs/:x': { noScripts: true } }],
    ['/blog/:slug()', { '/**': { noScripts: true }, '/:section/interactive': { noScripts: false } }],
  ] as const)('should keep client scripts for %s when only some paths have noScripts', (path, rules) => {
    const covered = markPagesCoveredByRouteRule([{ path, file: 'page.vue' }], createNitro(rules), {
      matching: getRouteRulesMatching(undefined),
      isCovered: rule => !!rule.noScripts,
      mark: () => {},
    })
    expect(covered).toBe(false)
  })

  it('should not report coverage from a literal rule matching the probe segment', () => {
    const nitro = createNitro({
      '/**': { ssr: true },
      '/__nuxt_route_rule_probe__': { ssr: false },
    })
    expect(isCovered(nitro, [{ path: '/:slug()', file: 'slug.vue' }]).get('/:slug()')).toBe(false)
  })

  it('should not report coverage for an unconstrained page from a constrained route rule', () => {
    const nitro = createNitro({
      '/foo/:x([a-z_]+)': { ssr: false },
    })
    expect(isCovered(nitro, [{ path: '/foo/:x()', file: 'x.vue' }]).get('/foo/:x()')).toBe(false)
  })

  it('should report coverage for an unconstrained page from an unconstrained route rule', () => {
    const nitro = createNitro({
      '/foo/:x': { ssr: false },
    })
    expect(isCovered(nitro, [{ path: '/foo/:x()', file: 'x.vue' }]).get('/foo/:x()')).toBe(true)
  })

  it('should not report coverage when a constrained route rule carves out part of the region', () => {
    const nitro = createNitro({
      '/foo/**': { ssr: false },
      '/foo/:x([0-9]+)': { ssr: true },
    })
    expect(isCovered(nitro, [{ path: '/foo/:x()', file: 'x.vue' }]).get('/foo/:x()')).toBe(false)
  })

  it('should not report coverage for a constrained page from a constrained route rule', () => {
    const nitro = createNitro({
      '/foo/:x([a-z_]+)': { ssr: false },
    })
    expect(isCovered(nitro, [{ path: '/foo/:x([a-z_]+)', file: 'x.vue' }]).get('/foo/:x([a-z_]+)')).toBe(false)
  })

  it('should treat an escaped colon as a literal segment rather than a param', () => {
    const nitro = createNitro({
      '/test\\:name': { ssr: false },
    })
    expect(isCovered(nitro, [{ path: '/test\\:name', file: 'test.vue' }]).get('/test\\:name')).toBe(true)
  })

  it('should report coverage when app.baseURL is set', async () => {
    let nitro: NitroInstance | undefined
    const nuxt = await loadNuxt({
      cwd: pagesFixtureDir,
      ready: true,
      overrides: {
        app: { baseURL: '/sub/' },
        routeRules: { '/admin/**': { ssr: false } },
        modules: [
          (_options, nuxt) => {
            nuxt.hook('nitro:init', (n) => { nitro = n })
          },
        ],
      },
    })
    try {
      expect(nitro).toBeDefined()
      const marks = new Map<string, boolean>()
      markPagesCoveredByRouteRule([{ path: '/admin', file: 'admin.vue' }], nitro!, {
        matching: getRouteRulesMatching(nuxt),
        isCovered: rules => rules.ssr === false,
        mark: (_page, covered, resolvedPath) => { marks.set(resolvedPath, covered) },
      })
      expect(marks.get('/admin')).toBe(true)
    } finally {
      await nuxt.close()
    }
  })

  it('should match pages against percent-encoded route rule keys', async () => {
    let nitro: Nitro | undefined
    const nuxt = await loadNuxt({
      cwd: pagesFixtureDir,
      ready: false,
      overrides: {
        routeRules: {
          '/café/**': { ssr: false },
          '/café/secret': { ssr: true },
        },
      },
    })
    nuxt.hook('nitro:init', (instance) => { nitro = instance as Nitro })
    try {
      await nuxt.ready()
      const marks = isCovered(nitro!, [
        { path: '/café/about', file: 'about.vue' },
        { path: '/caf%C3%A9/contact', file: 'contact.vue' },
        { path: '/café/:id()', file: 'id.vue' },
      ])
      expect(Object.fromEntries(marks)).toEqual({
        '/café/about': true,
        '/caf%C3%A9/contact': true,
        '/café/:id()': false,
      })
    } finally {
      await nuxt.close()
    }
  })

  it('should apply method-scoped rules that match a page request', () => {
    const nitro = createNitro({
      '/admin/**': { ssr: false },
      'GET /admin/settings': { ssr: true },
      'GET /dashboard/**': { ssr: false },
      'POST /dashboard/**': { ssr: true },
    })
    const marks = isCovered(nitro, [
      { path: '/admin/settings', file: 'settings.vue' },
      { path: '/admin/:id()', file: 'admin.vue' },
      { path: '/dashboard', file: 'dashboard.vue', children: [{ path: ':id()', file: 'id.vue' }] },
    ])
    expect(marks.get('/admin/settings')).toBe(false)
    expect(marks.get('/admin/:id()')).toBe(false)
    expect(marks.get('/dashboard')).toBe(true)
    expect(marks.get('/dashboard/:id()')).toBe(true)
  })

  it('should cover nested pages from a single `*` rule', () => {
    const nitro = createNitro({ '/foo/*': { ssr: false } })
    expect(isCovered(nitro, [{ path: '/foo/bar/:id()', file: 'id.vue' }]).get('/foo/bar/:id()')).toBe(true)
  })

  it('should end a param name at a hyphen in a route rule', () => {
    const nitro = createNitro({ '/foo/:user-id': { ssr: false } })
    expect(isCovered(nitro, [{ path: '/foo/:x()', file: 'x.vue' }]).get('/foo/:x()')).toBe(false)
  })

  it('should probe route rules with the param syntax of the matching', () => {
    const nitro = createNitro({ '/foo/:user-id': { ssr: false } })
    const defaults = getRouteRulesMatching(undefined)
    const probes: string[] = []
    const matching: RouteRulesMatching = {
      ...defaults,
      paramRE: /^:[\w-]+/,
      createRawRouter (routes) {
        const router = defaults.createRawRouter(routes.map(r => ({ ...r, route: r.route.replace(/:[\w-]+/g, (_, offset) => `:p${offset}`) })))
        return {
          ...router,
          routes,
          matchAll (method, path) {
            probes.push(path)
            return router.matchAll(method, path)
          },
        }
      },
    }
    expect(isCovered(nitro, [{ path: '/foo/:x()', file: 'x.vue' }], matching).get('/foo/:x()')).toBe(true)
    expect(probes).toContain('/foo/__nuxt_route_rule_probe__')
    expect(probes.filter(path => path.endsWith('-id'))).toEqual([])
  })

  it('should account for parent aliases when checking coverage of nested child routes', () => {
    const partialNitro = createNitro({
      '/admin/**': { ssr: false },
    })
    const partialMarks = isCovered(partialNitro, [
      {
        path: '/admin',
        alias: '/dashboard',
        file: 'admin.vue',
        children: [
          { path: 'users', file: 'admin/users.vue' },
          { path: '/admin/absolute', file: 'admin/absolute.vue' },
        ],
      },
    ])
    expect(partialMarks.get('/admin')).toBe(false)
    expect(partialMarks.get('/admin/users')).toBe(false)
    expect(partialMarks.get('/admin/absolute')).toBe(true)

    const fullNitro = createNitro({
      '/admin/**': { ssr: false },
      '/dashboard/**': { ssr: false },
    })
    const fullMarks = isCovered(fullNitro, [
      {
        path: '/admin',
        alias: '/dashboard',
        file: 'admin.vue',
        children: [
          { path: 'users', file: 'admin/users.vue' },
        ],
      },
    ])
    expect(fullMarks.get('/admin')).toBe(true)
    expect(fullMarks.get('/admin/users')).toBe(true)
  })

  it('should account for relative child aliases under an aliased parent', () => {
    const pages: NuxtPage[] = [
      {
        path: '/admin',
        alias: '/dashboard',
        file: 'admin.vue',
        children: [
          { path: 'users', alias: 'members', file: 'admin/users.vue' },
        ],
      },
    ]

    const partialNitro = createNitro({
      '/admin/**': { ssr: false },
      '/dashboard': { ssr: false },
      '/dashboard/users': { ssr: false },
    })
    const partialMarks = isCovered(partialNitro, pages)
    expect(partialMarks.get('/admin')).toBe(false)
    expect(partialMarks.get('/admin/users')).toBe(false)

    const fullNitro = createNitro({
      '/admin/**': { ssr: false },
      '/dashboard': { ssr: false },
      '/dashboard/users': { ssr: false },
      '/dashboard/members': { ssr: false },
    })
    const fullMarks = isCovered(fullNitro, pages)
    expect(fullMarks.get('/admin')).toBe(true)
    expect(fullMarks.get('/admin/users')).toBe(true)
  })
})
