import { describe, expect, it } from 'vitest'
import { resolve } from 'pathe'
import { defu } from 'defu'
import { loadNuxt } from '@nuxt/kit'
import { createNitro } from 'nitro/builder'
import { createNormalizedRouteRulesRouter, normalizeRouteRuleLookupPath } from '@nuxt/kit/internal'
import type { Nuxt, NuxtConfig } from '@nuxt/schema'
import type { Nitro } from 'nitro/types'
import { withDiagnosticsAsync } from '../../../test/capture-console.ts'
import { setupPayloadRouteRules } from '../src/app-manifest.ts'

const fixtureDir = resolve(import.meta.dirname, '../../../test/fixtures/minimal')

async function withPayloadRules<T> (overrides: NuxtConfig, fn: (nitro: Nitro, nuxt: Nuxt) => T | Promise<T>) {
  let nitro: Nitro | undefined
  const nuxt = await loadNuxt({
    cwd: fixtureDir,
    dev: overrides.dev,
    ready: true,
    overrides: {
      ...overrides,
      _nitroMajor: 3,
      hooks: {
        'nitro:init' (_nitro) {
          nitro = _nitro
        },
      },
    },
  })
  try {
    await nitro!.hooks.callHook('build:before', nitro!)
    return await fn(nitro!, nuxt)
  } finally {
    await nuxt.close()
  }
}

function resolvePathRules (nitro: Nitro, path: string): Record<string, any> {
  const matcher = createNormalizedRouteRulesRouter(nitro.routing.routeRules.routes, '', true)
  return defu({}, ...matcher.matchAll('', normalizeRouteRuleLookupPath(path, true)).reverse())
}

function payloadKeys (nitro: Nitro): string[] {
  return Object.keys(nitro.options.routeRules).filter(route => /\/_payload\.js(?:on)?$/.test(route))
}

function applyPayloadRules (routeRules: Record<string, Record<string, any>>, options: { nuxt4Host: boolean, dev?: boolean, renderJsonPayloads?: boolean }): Nitro {
  const hooks: Record<string, (arg: any) => void> = {}
  const nitro = {
    options: { routeRules },
    routing: { routeRules: { routes: Object.entries(routeRules).map(([route, data]) => ({ route, data })) }, sync: () => {} },
    hooks: { hook: (name: string, fn: (arg: any) => void) => { hooks[name] = fn } },
  } as unknown as Nitro
  const nuxt = {
    options: { dev: !!options.dev, experimental: { renderJsonPayloads: options.renderJsonPayloads ?? true }, router: { options: {} } },
    hook: (name: string, fn: (arg: any) => void) => { hooks[name] = fn },
  } as unknown as Nuxt
  setupPayloadRouteRules(nuxt, { nuxt4Host: options.nuxt4Host })
  hooks['nitro:init']!(nitro)
  hooks['build:before']!(nitro)
  return nitro
}

describe('payload route rules', () => {
  it('copies the server rules of a route to its payload url', async () => {
    await withPayloadRules({
      routeRules: {
        '/admin/**': { ssr: false },
        '/admin/public': { ssr: true },
        '/admin/cached': { ssr: true, isr: 60, headers: { 'x-cached': '1' } },
        '/admin/explicit': { headers: { 'x-page': '1' } },
        '/admin/explicit/_payload.json': { headers: { 'x-payload': '1' } },
      },
    }, (nitro) => {
      expect(nitro.options.routeRules['/admin/cached/_payload.json']).toMatchObject({ isr: 60, headers: { 'x-cached': '1' } })
      expect(resolvePathRules(nitro, '/admin/explicit/_payload.json')).toMatchObject({ headers: { 'x-page': '1', 'x-payload': '1' } })
    })
  })

  it('adds the payload rules to the prerenderer', async () => {
    await withPayloadRules({
      routeRules: {
        '/admin/**': { ssr: false },
        '/admin/cached': { ssr: true, isr: 60 },
      },
    }, async (nitro) => {
      const prerenderer = await createNitro({ ...nitro.options._config, static: false, rootDir: nitro.options.rootDir, preset: 'nitro-prerender', logLevel: 0 })
      try {
        await nitro.hooks.callHook('prerender:init', prerenderer)
        expect(resolvePathRules(prerenderer, '/admin/cached/_payload.json')).toMatchObject({ isr: 60 })
      } finally {
        await prerenderer.close()
      }
    })
  })

  it('merges the payload rules of routes that differ only by a trailing slash', async () => {
    await withPayloadRules({
      routeRules: {
        '/foo/': { headers: { 'x-test': 'yes' } },
        '/foo': { headers: { 'x-other': 'yes' } },
      },
    }, (nitro) => {
      expect(resolvePathRules(nitro, '/foo/_payload.json')).toMatchObject({ headers: { 'x-test': 'yes', 'x-other': 'yes' } })
    })
  })

  it.for([4, 5] as const)('copies the server rules of a route to its `_payload.js` url on a Nuxt %i host', async (major) => {
    await withDiagnosticsAsync(() => withPayloadRules({
      modules: [(_options, nuxt) => { nuxt._version = `${major}.0.0` }],
      experimental: { renderJsonPayloads: false } as NuxtConfig['experimental'],
      routeRules: {
        '/admin/cached': { isr: 60 },
      },
    }, (nitro) => {
      expect(resolvePathRules(nitro, '/admin/cached/_payload.json')).toMatchObject({ isr: 60 })
      if (major === 4) {
        expect(resolvePathRules(nitro, '/admin/cached/_payload.js')).toMatchObject({ isr: 60 })
      } else {
        expect(resolvePathRules(nitro, '/admin/cached/_payload.js')).not.toHaveProperty('isr')
      }
    }), 'NUXT_B5030')
  })

  it('copies the rules of a trailing optional param to its payload urls under the rules of a more specific key, except to one a static key derives', () => {
    const nitro = applyPayloadRules({
      '/blog/:slug?': { isr: 60, headers: { 'x-winner': 'optional', 'x-optional': '1' } },
      '/blog': { headers: { 'x-winner': 'index', 'x-index': '1' } },
      '/blog/:slug': { headers: { 'x-winner': 'slug', 'x-slug': '1' } },
    }, { nuxt4Host: false })
    expect(nitro.options.routeRules['/blog/_payload.json']).toEqual({ headers: { 'x-winner': 'index', 'x-index': '1' } })
    expect(nitro.options.routeRules['/blog/:slug/_payload.json']).toEqual({ isr: 60, headers: { 'x-winner': 'slug', 'x-slug': '1', 'x-optional': '1' } })
    expect(payloadKeys(nitro).sort()).toEqual(['/blog/:slug/_payload.json', '/blog/_payload.json'])
  })

  it('copies no rules of a trailing optional param to a payload url a static key of another case derives', async () => {
    await withPayloadRules({
      router: { options: { caseSensitive: false } },
      routeRules: {
        '/DOCS': { headers: { 'x-static': '1' } },
        '/docs/:slug?': { headers: { 'x-dynamic': '1' } },
      },
    }, (nitro, nuxt) => {
      expect(nitro.options.routeRules['/DOCS/_payload.json']!.headers).toEqual({ 'x-static': '1' })
      expect(nitro.options.routeRules['/docs/_payload.json']).toBeUndefined()
      expect(nuxt.options._dynamicPayloadRouteRuleKeys).toEqual(['/docs/:slug/_payload.json'])
    })
  })

  it('copies no ssr setting to the payload url on a Nuxt 5 host', () => {
    const nitro = applyPayloadRules({
      '/admin/**': { ssr: false },
      '/admin/public': { ssr: true },
      '/admin/cached': { ssr: true, isr: 60 },
    }, { nuxt4Host: false })
    expect(payloadKeys(nitro)).toEqual(['/admin/cached/_payload.json'])
    expect(nitro.options.routeRules['/admin/cached/_payload.json']).toEqual({ isr: 60 })
  })

  it('adds no payload rule for a route that only sets its ssr setting on a Nuxt 5 host', () => {
    const nitro = applyPayloadRules({
      '/admin/**': { ssr: false },
      '/admin/public': { ssr: true },
      '/docs/**': { ssr: true },
      '/docs/spa': { ssr: false },
      '/prerendered': { prerender: true },
    }, { nuxt4Host: false })
    expect(payloadKeys(nitro)).toEqual([])
  })

  it('marks no client-only payload prerendered in development', () => {
    const routeRules = { '/spa': { ssr: false, prerender: true } }
    expect(payloadKeys(applyPayloadRules(routeRules, { nuxt4Host: false, dev: true }))).toEqual([])
    expect(applyPayloadRules(routeRules, { nuxt4Host: true, dev: true }).options.routeRules['/spa/_payload.json']).toEqual({ ssr: false })
  })

  it('adds the payload rule of a route whose ssr setting its payload url does not match on a Nuxt 4 host', () => {
    const nitro = applyPayloadRules({
      '/admin/**': { ssr: false },
      '/admin/public': { ssr: true },
      '/admin/spa': { ssr: false },
    }, { nuxt4Host: true, renderJsonPayloads: false })
    expect(payloadKeys(nitro)).toEqual(['/admin/public/_payload.json', '/admin/public/_payload.js'])
    expect(nitro.options.routeRules['/admin/public/_payload.json']).toEqual({ ssr: true })
  })

  it('marks the payload of a server-rendered route prerendered in development', async () => {
    await withPayloadRules({
      dev: true,
      routeRules: {
        '/admin/**': { ssr: false },
        '/admin/public': { ssr: true, prerender: true },
        '/prerendered': { prerender: true },
      },
    }, (nitro) => {
      expect(resolvePathRules(nitro, '/admin/public/_payload.json')).toMatchObject({ prerender: true })
      expect(resolvePathRules(nitro, '/prerendered/_payload.json')).toMatchObject({ prerender: true })
    })
  })

  it('records the payload rules it creates, and not ones the app authored a rule for', async () => {
    await withPayloadRules({
      routeRules: {
        '/headers': { headers: { 'x-a': '1' } },
        '/cached': { cache: { maxAge: 60 } },
        '/cached/_payload.json': { redirect: '/target' },
      },
    }, (nitro, nuxt) => {
      expect(nuxt.options._payloadRouteRuleKeys).toEqual(['/headers/_payload.json'])
      expect(nitro.options.routeRules['/cached/_payload.json']).toHaveProperty('redirect')
    })
  })

  it('records the payload rules it derives only from keys with a dynamic segment', async () => {
    await withPayloadRules({
      routeRules: {
        '/blog/:slug?': { headers: { 'cache-control': 'public, max-age=3600' } },
        '/blog/:id': { headers: { 'cache-control': 'private, no-store' } },
        '/docs': { headers: { 'x-static': '1' } },
        '/docs/:slug?': { headers: { 'cache-control': 'public' } },
        '/docs/:id': { headers: { 'cache-control': 'private' } },
      },
    }, (nitro, nuxt) => {
      expect(nuxt.options._payloadRouteRuleKeys).toEqual(expect.arrayContaining(['/blog/_payload.json', '/docs/_payload.json']))
      expect(new Set(nuxt.options._dynamicPayloadRouteRuleKeys)).toEqual(new Set(nuxt.options._payloadRouteRuleKeys.filter(key => key !== '/docs/_payload.json')))
      expect(nitro.options.routeRules['/docs/_payload.json']!.headers).toEqual({ 'x-static': '1' })
    })
  })
})
