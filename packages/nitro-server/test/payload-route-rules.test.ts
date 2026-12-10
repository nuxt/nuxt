import { describe, expect, it } from 'vitest'
import { resolve } from 'pathe'
import { defu } from 'defu'
import { loadNuxt } from '@nuxt/kit'
import { createNitro } from 'nitro/builder'
import { createNormalizedRouteRulesRouter, normalizeRouteRuleLookupPath } from '@nuxt/kit/internal'
import type { Nuxt, NuxtConfig } from '@nuxt/schema'
import type { Nitro } from 'nitro/types'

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

describe('payload route rules', () => {
  it('renders the payload of a server-rendered route under a client-only catch-all', async () => {
    await withPayloadRules({
      routeRules: {
        '/admin/**': { ssr: false },
        '/admin/public': { ssr: true },
        '/admin/trailing/': { ssr: true },
        '/admin/prerendered': { ssr: true, prerender: true },
        '/admin/explicit': { ssr: true },
        '/admin/explicit/_payload.json': { headers: { 'x-payload': '1' } },
        '/admin/opted-out': { ssr: true },
        '/admin/opted-out/_payload.json': { ssr: false },
      },
    }, (nitro) => {
      expect(resolvePathRules(nitro, '/admin/public')).toMatchObject({ ssr: true })
      expect(resolvePathRules(nitro, '/admin/public/_payload.json')).toMatchObject({ ssr: true })
      expect(resolvePathRules(nitro, '/admin/trailing/_payload.json')).toMatchObject({ ssr: true })
      expect(resolvePathRules(nitro, '/admin/prerendered/_payload.json')).toMatchObject({ ssr: true })
      expect(resolvePathRules(nitro, '/admin/explicit/_payload.json')).toMatchObject({ ssr: true, headers: { 'x-payload': '1' } })
      expect(resolvePathRules(nitro, '/admin/opted-out/_payload.json')).toMatchObject({ ssr: false })
      expect(resolvePathRules(nitro, '/admin/other/_payload.json')).toMatchObject({ ssr: false })
    })
  })

  it('adds the payload rules to the prerenderer', async () => {
    await withPayloadRules({
      routeRules: {
        '/admin/**': { ssr: false },
        '/admin/public': { ssr: true },
      },
    }, async (nitro) => {
      const prerenderer = await createNitro({ ...nitro.options._config, static: false, rootDir: nitro.options.rootDir, preset: 'nitro-prerender', logLevel: 0 })
      try {
        await nitro.hooks.callHook('prerender:init', prerenderer)
        expect(resolvePathRules(prerenderer, '/admin/public/_payload.json')).toMatchObject({ ssr: true })
      } finally {
        await prerenderer.close()
      }
    })
  })

  it('merges the payload rules of routes that differ only by a trailing slash', async () => {
    await withPayloadRules({
      routeRules: {
        '/**': { ssr: false },
        '/foo/': { ssr: true, headers: { 'x-test': 'yes' } },
        '/foo': { ssr: true },
      },
    }, (nitro) => {
      expect(resolvePathRules(nitro, '/foo/_payload.json')).toMatchObject({ ssr: true, headers: { 'x-test': 'yes' } })
    })
  })

  it('renders the `_payload.js` of a server-rendered route under a client-only catch-all', async () => {
    await withPayloadRules({
      experimental: { renderJsonPayloads: false } as NuxtConfig['experimental'],
      routeRules: {
        '/admin/**': { ssr: false },
        '/admin/public': { ssr: true },
      },
    }, (nitro) => {
      expect(resolvePathRules(nitro, '/admin/public/_payload.json')).toMatchObject({ ssr: true })
      expect(resolvePathRules(nitro, '/admin/public/_payload.js')).toMatchObject({ ssr: true })
    })
  })

  it('renders the payload of a client-only route under a server-rendered catch-all on the client', async () => {
    await withPayloadRules({
      routeRules: {
        '/docs/**': { ssr: true, prerender: true },
        '/docs/spa': { ssr: false },
      },
    }, (nitro) => {
      expect(resolvePathRules(nitro, '/docs/spa/_payload.json')).toMatchObject({ ssr: false })
      expect(resolvePathRules(nitro, '/docs/other/_payload.json')).toMatchObject({ ssr: true })
    })
  })

  it('adds no payload rule where the payload url already resolves to the ssr setting of the route', async () => {
    await withPayloadRules({
      routeRules: {
        '/admin/**': { ssr: false },
        '/admin/spa': { ssr: false },
        '/plain': { ssr: true },
        '/prerendered': { prerender: true },
      },
    }, (nitro) => {
      expect(Object.keys(nitro.options.routeRules).filter(route => route.endsWith('/_payload.json'))).toEqual([])
    })
  })

  it('marks the payload of a server-rendered route prerendered in development', async () => {
    await withPayloadRules({
      dev: true,
      routeRules: {
        '/admin/**': { ssr: false },
        '/admin/public': { ssr: true, prerender: true },
        '/prerendered': { prerender: true },
        '/spa': { ssr: false, prerender: true },
      },
    }, (nitro) => {
      expect(resolvePathRules(nitro, '/admin/public/_payload.json')).toMatchObject({ ssr: true, prerender: true })
      expect(resolvePathRules(nitro, '/prerendered/_payload.json')).toMatchObject({ ssr: true, prerender: true })
      expect(nitro.options.routeRules['/spa/_payload.json']).toEqual({ ssr: false })
    })
  })

  it('records the payload rules it creates, and not ones the app authored a rule for', async () => {
    await withPayloadRules({
      routeRules: {
        '/spa': { ssr: false },
        '/cached': { cache: { maxAge: 60 } },
        '/cached/_payload.json': { redirect: '/target' },
      },
    }, (nitro, nuxt) => {
      expect(nuxt.options._payloadRouteRuleKeys).toEqual(['/spa/_payload.json'])
      expect(nitro.options.routeRules['/cached/_payload.json']).toHaveProperty('redirect')
    })
  })
})
