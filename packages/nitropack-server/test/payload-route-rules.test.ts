import { describe, expect, it } from 'vitest'
import { resolve } from 'pathe'
import { loadNuxt } from '@nuxt/kit'
import { createNitro } from 'nitropack'
import type { Nuxt, NuxtConfig } from '@nuxt/schema'
import type { Nitro } from 'nitropack/types'
import { createNormalizedRouteRulesRouter, resolveRouteRules } from '../src/route-rules-utils.ts'

const fixtureDir = resolve(import.meta.dirname, '../../../test/fixtures/minimal')

async function withPayloadRules<T> (overrides: NuxtConfig, fn: (nitro: Nitro, nuxt: Nuxt) => T | Promise<T>) {
  let nitro: Nitro | undefined
  const nuxt = await loadNuxt({
    cwd: fixtureDir,
    dev: overrides.dev,
    ready: true,
    overrides: {
      ...overrides.dev ? { builder: 'webpack' as const } : {},
      ...overrides,
      server: { builder: '@nuxt/nitropack-server' },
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
  const matcher = createNormalizedRouteRulesRouter(Object.entries(nitro.options.routeRules).map(([route, data]) => ({ route, data })), '', true)
  return resolveRouteRules(matcher, path, true)
}

describe('payload route rules', () => {
  it('copies the server rules of a route to its payload url', async () => {
    await withPayloadRules({
      routeRules: {
        '/admin/**': { ssr: false },
        '/admin/public': { ssr: true },
        '/admin/cached': { ssr: true, isr: 60, headers: { 'x-cached': '1' } },
        '/admin/trailing/': { swr: 60 },
        '/admin/explicit': { headers: { 'x-page': '1' } },
        '/admin/explicit/_payload.json': { headers: { 'x-payload': '1' } },
      },
    }, (nitro) => {
      expect(nitro.options.routeRules['/admin/public/_payload.json']).toBeUndefined()
      expect(nitro.options.routeRules['/admin/cached/_payload.json']).toEqual({ isr: 60, headers: { 'x-cached': '1' } })
      expect(nitro.options.routeRules['/admin/trailing/_payload.json']).toMatchObject({ cache: { maxAge: 60, swr: true } })
      expect(resolvePathRules(nitro, '/admin/explicit/_payload.json')).toMatchObject({ headers: { 'x-page': '1', 'x-payload': '1' } })
    })
  })

  it('copies the rules of a trailing optional param to its payload urls under the rules of a more specific key, except to one a static key derives', async () => {
    await withPayloadRules({
      routeRules: {
        '/blog/:slug?': { isr: 60, headers: { 'x-winner': 'optional', 'x-optional': '1' } },
        '/blog': { headers: { 'x-winner': 'index', 'x-index': '1' } },
        '/blog/:slug': { headers: { 'x-winner': 'slug', 'x-slug': '1' } },
      },
    }, (nitro) => {
      expect(nitro.options.routeRules['/blog/_payload.json']).toEqual({ headers: { 'x-winner': 'index', 'x-index': '1' } })
      expect(nitro.options.routeRules['/blog/:slug/_payload.json']).toEqual({ isr: 60, headers: { 'x-winner': 'slug', 'x-slug': '1', 'x-optional': '1' } })
    })
  })

  it('copies no rules of a trailing optional param to a payload url a static key of another case derives', async () => {
    await withPayloadRules({
      router: { options: { sensitive: false } },
      routeRules: {
        '/DOCS': { headers: { 'x-static': '1' } },
        '/docs/:slug?': { headers: { 'x-dynamic': '1' } },
      },
    }, (nitro, nuxt) => {
      expect(nitro.options.routeRules['/DOCS/_payload.json']).toEqual({ headers: { 'x-static': '1' } })
      expect(nitro.options.routeRules['/docs/_payload.json']).toBeUndefined()
      expect(nuxt.options._dynamicPayloadRouteRuleKeys).toEqual(['/docs/:slug/_payload.json'])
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
        expect(prerenderer.options.runtimeConfig.nitro.routeRules?.['/admin/cached/_payload.json']).toEqual({ isr: 60 })
      } finally {
        await prerenderer.close()
      }
    })
  })

  it('gives the prerenderer runtime config the route rule keys its matcher returns', async () => {
    await withPayloadRules({
      routeRules: {
        '/s/:a/x': { headers: { 'x-a': '1' } },
        '/s/:b': { ssr: false },
      },
    }, async (nitro) => {
      const prerenderer = await createNitro({ ...nitro.options._config, static: false, rootDir: nitro.options.rootDir, preset: 'nitro-prerender', logLevel: 0 })
      try {
        await nitro.hooks.callHook('prerender:init', prerenderer)
        const rollupConfig = { plugins: [] as Array<{ name: string, buildStart?: () => void }> }
        await prerenderer.hooks.callHook('rollup:before', prerenderer, rollupConfig as any)
        for (const plugin of rollupConfig.plugins) { plugin.buildStart?.() }
        expect(prerenderer.options.runtimeConfig.nitro.routeRules).toMatchObject({ '/s/:a': { ssr: false }, '/s/:a/x': { headers: { 'x-a': '1' } } })
      } finally {
        await prerenderer.close()
      }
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
      expect(nitro.options.routeRules['/admin/public/_payload.json']).toEqual({ prerender: true })
      expect(nitro.options.routeRules['/prerendered/_payload.json']).toEqual({ prerender: true })
      expect(nitro.options.routeRules['/spa/_payload.json']).toBeUndefined()
    })
  })

  it('records the payload rules it creates, and not ones the app authored a rule for', async () => {
    await withPayloadRules({
      routeRules: {
        '/spa': { ssr: false },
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
