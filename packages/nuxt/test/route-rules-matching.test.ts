import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { fileURLToPath } from 'node:url'
import { join, normalize } from 'pathe'
import { withoutTrailingSlash } from 'ufo'
import { afterEach, describe, expect, it, onTestFinished, vi } from 'vitest'
import { getRouteRulesMatching, pageDiagnostics } from '@nuxt/kit/internal'
import type { RouteRulesMatching } from '@nuxt/kit/internal'
import type { NitroInstance, NuxtConfig, NuxtPage } from 'nuxt/schema'

import { loadNuxt } from '../src/index.ts'
import { createApp } from '../src/core/app.ts'
import { nuxtConfigTemplate, routeRulesTemplate } from '../src/core/templates.ts'
import { markPagesForRouteRules } from '../src/pages/route-coverage.ts'
import { augmentPages } from '../src/pages/utils.ts'
import { withDiagnosticsAsync } from '../../../test/capture-console.ts'

const pagesFixtureDir = withoutTrailingSlash(normalize(fileURLToPath(new URL('./pages-fixture', import.meta.url))))

const defaultMatching = getRouteRulesMatching(undefined)

type MatchingSpies = { [K in keyof RouteRulesMatching]: RouteRulesMatching[K] extends (...args: any[]) => any ? ReturnType<typeof vi.fn> : never }

function spyOnMatching (matching: RouteRulesMatching): MatchingSpies {
  const spies = {} as Record<string, unknown>
  for (const key of Object.keys(matching) as (keyof RouteRulesMatching)[]) {
    if (typeof matching[key] === 'function') {
      spies[key] = vi.spyOn(matching, key as any)
    }
  }
  return spies as MatchingSpies
}

function createBuilderMatching (): RouteRulesMatching {
  return { ...defaultMatching }
}

afterEach(() => {
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
})

async function loadWithMatching (matching: RouteRulesMatching | undefined, overrides: NuxtConfig = {}) {
  let nitro: NitroInstance | undefined
  const builder = await import('@nuxt/nitro-server')
  const nuxt = await loadNuxt({
    cwd: pagesFixtureDir,
    ready: true,
    overrides: {
      server: { builder: matching ? { bundle: builder.bundle, meta: builder.meta, routeRulesMatching: matching } as any : undefined },
      router: { options: { caseSensitive: false } },
      experimental: { early404: true, templateDiagnostics: true },
      routeRules: {
        '/admin/**': { ssr: false },
        '/docs/**': { noScripts: true },
        '/static': { prerender: true },
        '/old/**': { redirect: '/new/**' },
      },
      modules: [
        (_options, nuxt) => {
          nuxt.hook('nitro:init', (n) => { nitro = n })
        },
      ],
      ...overrides,
    },
  })
  onTestFinished(() => nuxt.close())
  return { nuxt, nitro: nitro! }
}

const pages = (): NuxtPage[] => [
  { path: '/', file: `${pagesFixtureDir}/pages/index.vue` },
  { path: '/static', file: `${pagesFixtureDir}/pages/index.vue` },
  { path: '/admin/:id()', file: `${pagesFixtureDir}/pages/admin.vue` },
  { path: '/docs/:id()', file: `${pagesFixtureDir}/pages/docs.vue` },
]

describe.each([
  ['the matching the server builder supplies', true],
  ['the default matching when the server builder supplies none', false],
] as const)('route rule call sites', (label, supplied) => {
  async function load () {
    const matching = supplied ? createBuilderMatching() : defaultMatching
    const spies = spyOnMatching(matching)
    return { ...await loadWithMatching(supplied ? matching : undefined), spies }
  }

  it(`uses ${label} in the route rules template`, async () => {
    const { nuxt, spies } = await load()
    await routeRulesTemplate.getContents!({ nuxt, app: undefined!, options: routeRulesTemplate.options! })
    for (const key of ['resolveRoutes', 'assertEncodingIndependentRouteRuleKey', 'assertCaseIndependentRouteRuleKey', 'resolvePageRoutes', 'isWildcardRedirect', 'createRouter', 'genNormalizePathCode', 'genResolveWildcardRedirectCode'] as const) {
      expect(spies[key], key).toHaveBeenCalled()
    }
  })

  it(`uses ${label} in the pages module`, async () => {
    const { nuxt, nitro, spies } = await load()
    nuxt.apps.default = createApp(nuxt, { pages: pages() })

    await nuxt.callHook('pages:extend', [])
    expect(spies.resolveRoutes).toHaveBeenCalledWith(nuxt)
    expect(spies.resolvePageRoutes).toHaveBeenCalled()

    await nuxt.callHook('pages:resolved', pages())
    await nuxt.callHook('nitro:build:before', nitro)
    expect(spies.resolveServerRoutes).toHaveBeenCalledWith(nitro)
    expect(spies.createRouter).toHaveBeenCalled()
    expect(spies.resolveRouteRules).toHaveBeenCalled()
    expect(nitro.options.prerender.routes).toContain('/static')
    expect(spies.normalizeRouteRulePath).toHaveBeenCalled()

    spies.parseRoute.mockClear()
    await nuxt.callHook('app:templatesGenerated', nuxt.apps.default!, [], {})
    expect(spies.parseRoute).toHaveBeenCalled()
    expect(spies.createPatternMatcher).toHaveBeenCalled()
  })

  it(`uses ${label} to mark pages covered by route rules`, async () => {
    const { nuxt, nitro, spies } = await load()
    markPagesForRouteRules(nuxt, pages(), nitro)
    expect(spies.resolveServerRoutes).toHaveBeenCalledWith(nitro)
    expect(spies.createRawRouter).toHaveBeenCalled()
    expect(spies.encodeRoutePattern).toHaveBeenCalled()
    expect(nuxt.options._spaOnlyPageSources).toEqual(['pages/admin.vue'])
    expect(nuxt.options._noScriptsPageSources).toEqual(['pages/docs.vue'])
  })
})

describe('a server builder matching', () => {
  it('decides which redirects the route rules template treats as wildcards', async () => {
    const { nuxt } = await loadWithMatching({ ...defaultMatching, isWildcardRedirect: () => false })
    const contents = await routeRulesTemplate.getContents!({ nuxt, app: undefined!, options: routeRulesTemplate.options! })
    expect(contents).not.toContain('resolveWildcardRedirect')
    expect(contents).toContain('{redirect: "/new/**"}')
  })

  const serverRoutes = (data: Record<string, unknown>): RouteRulesMatching => ({
    ...defaultMatching,
    resolveServerRoutes: () => [{ route: '/server/**', method: '', data }],
  })

  async function hasPrerenderPlugin (matching: RouteRulesMatching | undefined) {
    const { nuxt } = await loadWithMatching(matching, { routeRules: {} })
    const app = createApp(nuxt, { pages: pages(), middleware: [] })
    await nuxt.callHook('app:resolve', app)
    return app.plugins.some(plugin => plugin.src.includes('plugins/prerender.server'))
  }

  async function payloadExtraction (matching: RouteRulesMatching | undefined) {
    const { nuxt } = await loadWithMatching(matching, { routeRules: {}, experimental: { payloadExtraction: true } })
    const contents = await nuxtConfigTemplate.getContents!({ nuxt, app: createApp(nuxt, { pages: pages() }), options: {} })
    return contents.match(/export const payloadExtraction = (\w+)/)![1]
  }

  it('decides whether the prerender plugin is added', async () => {
    expect(await hasPrerenderPlugin(undefined)).toBe(false)
    expect(await hasPrerenderPlugin(serverRoutes({ prerender: true }))).toBe(true)
  })

  it('decides whether cached routes enable payload extraction', async () => {
    expect(await payloadExtraction(undefined)).toBe('false')
    expect(await payloadExtraction(serverRoutes({ isr: true }))).toBe('true')
  })

  it('decides whether prerender rules enable payload extraction', async () => {
    expect(await payloadExtraction(serverRoutes({ prerender: true }))).toBe('true')
  })

  it('normalises the early 404 patterns and client-only page sources', async () => {
    const { nuxt, nitro } = await loadWithMatching({ ...defaultMatching, normalizeRouteRulePath: path => `builder:${path}` })
    nuxt.apps.default = createApp(nuxt, { pages: pages() })
    await nuxt.callHook('nitro:build:before', nitro)
    const options = nitro.options as { _early404PagePatterns?: string[], _spaPageSources?: Record<string, string[]> }
    expect(options._early404PagePatterns).toContain('builder:/admin/:_0')
    expect(Object.keys(options._spaPageSources!)).toContain('builder:/admin/:_0')
  })

  it.each(['hashMode: true', 'history: base => createWebHashHistory(base)'])('skips the early 404 patterns when a router options file sets `%s`', async (option) => {
    const dir = mkdtempSync(join(tmpdir(), 'nuxt-router-options-'))
    onTestFinished(() => rmSync(dir, { recursive: true, force: true }))
    const path = join(dir, 'router.options.ts')
    writeFileSync(path, `export default { ${option} }`)
    const { nuxt, nitro } = await loadWithMatching(undefined, {
      hooks: { 'pages:routerOptions': ({ files }) => { files.push({ path }) } },
    })
    nuxt.apps.default = createApp(nuxt, { pages: pages() })
    await nuxt.callHook('nitro:build:before', nitro)
    expect((nitro.options as { _early404PagePatterns?: string[] })._early404PagePatterns).toBeUndefined()
  })

  async function early404Patterns (meta: string, experimental: NuxtConfig['experimental'] = {}) {
    const { nuxt, nitro } = await loadWithMatching(undefined, { experimental: { early404: true, ...experimental } })
    const file = `${pagesFixtureDir}/pages/child.vue`
    const pages: NuxtPage[] = [{ path: '/parent', children: [{ path: 'child', file }] }]
    await augmentPages(pages, { [file]: `<script setup>definePageMeta(${meta})</script>` }, { nuxt, fullyResolvedPaths: new Set([file]) })
    nuxt.apps.default = createApp(nuxt, { pages })
    await nuxt.callHook('nitro:build:before', nitro)
    return (nitro.options as { _early404PagePatterns?: string[] })._early404PagePatterns
  }

  it.each(['{ path: PATH }', '{ alias: ALIAS }', '{ alias: [\'/static\', ALIAS] }'])('uses the file path of a page in the early 404 patterns when it sets `%s`', async (meta) => {
    expect(await withDiagnosticsAsync(() => early404Patterns(meta), 'NUXT_B4038')).toEqual(expect.arrayContaining(['/parent', '/parent/child']))
  })

  it('names the pages that match every path when it skips the early 404 patterns', async () => {
    const report = vi.spyOn(pageDiagnostics, 'NUXT_B4019')
    const { nuxt, nitro } = await loadWithMatching(undefined, { experimental: { early404: true } })
    nuxt.apps.default = createApp(nuxt, { pages: [{ path: '/about' }, { path: '/u-:id' }] })
    await withDiagnosticsAsync(async () => { await nuxt.callHook('nitro:build:before', nitro) }, 'NUXT_B4019')
    expect((nitro.options as { _early404PagePatterns?: string[] })._early404PagePatterns).toBeUndefined()
    expect(report).toHaveBeenCalledWith({ paths: ['/u-:id'] })
  })

  it('skips the early 404 patterns without `scanPageMeta`', async () => {
    expect(await early404Patterns('{ ...shared }', { scanPageMeta: false })).toBeUndefined()
  })

  it('uses the file path of a page in the early 404 patterns when its metadata has a spread', async () => {
    expect(await early404Patterns('{ ...shared }')).toEqual(['/parent', '/parent/child'])
  })

  it('keeps the early 404 patterns when the runtime metadata of a page cannot change its routes', async () => {
    expect(await early404Patterns('{ path: \'/custom\', alias: [\'/other\'], name: NAME, middleware: () => {} }')).toEqual(['/parent', '/custom', '/other'])
  })
})

describe('getRouteRulesMatching', () => {
  function createServerBuilder (source: string) {
    const dir = mkdtempSync(join(tmpdir(), 'nuxt-server-builder-'))
    onTestFinished(() => rmSync(dir, { recursive: true, force: true }))
    const path = join(dir, 'acme-server.mjs')
    writeFileSync(path, source)
    return path
  }

  async function load (builder: string) {
    let duringSetup: RouteRulesMatching | undefined
    const nuxt = await loadNuxt({
      cwd: pagesFixtureDir,
      overrides: {
        server: { builder },
        modules: [(_options, nuxt) => { duringSetup = getRouteRulesMatching(nuxt) }],
      },
    })
    onTestFinished(() => nuxt.close())
    return { nuxt, duringSetup }
  }

  it('reads the `routeRulesMatching` export of a server builder, before modules run', async () => {
    const matching = createBuilderMatching()
    vi.stubGlobal('__acmeRouteRulesMatching', matching)
    const { nuxt, duringSetup } = await load(createServerBuilder(`
      export async function bundle () {}
      export const routeRulesMatching = globalThis.__acmeRouteRulesMatching
    `))
    expect(duringSetup).toBe(matching)
    expect(getRouteRulesMatching(nuxt)).toBe(matching)
  })

  it('falls back to the default matching for a server builder without one', async () => {
    const { nuxt, duringSetup } = await load(createServerBuilder('export async function bundle () {}'))
    expect(duringSetup).toBe(defaultMatching)
    expect(getRouteRulesMatching(nuxt)).toBe(defaultMatching)
  })

  it('falls back to the default matching before a server builder loads', () => {
    expect(getRouteRulesMatching({ options: {} } as any)).toBe(defaultMatching)
  })
})
