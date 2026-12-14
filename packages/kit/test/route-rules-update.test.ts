import type { Nuxt } from '@nuxt/schema'
import { describe, expect, it, vi } from 'vitest'

import { runWithNuxtContext } from '../src/context.ts'
import { normalizeRouteRules } from '../src/internal/route-rules.ts'
import { writeRouteRules } from '../src/internal/route-rules-update.ts'
import { updateRouteRules } from '../src/nitro.ts'

function createMockNuxt (nitro?: Record<string, any>) {
  return {
    options: { routeRules: {}, app: { baseURL: '/' } },
    hook: vi.fn(),
    callHook: vi.fn(),
    _nitro: nitro,
  } as unknown as Nuxt
}

function createMockNitro (routeRules: Record<string, Record<string, any>>) {
  const nitro: Record<string, any> = {
    options: { routeRules },
    routing: { routeRules: { routes: [] }, sync: vi.fn() },
    updateConfig: vi.fn((config: Record<string, any>) => {
      nitro.options.routeRules = normalizeRouteRules(config.routeRules)
    }),
  }
  return nitro
}

describe('updateRouteRules', () => {
  it('merges into the configured rules before there is a server', async () => {
    const nuxt = createMockNuxt()
    nuxt.options.routeRules = { '/blog/**': { swr: 60, headers: { 'x-blog': 'yes' } } }

    await runWithNuxtContext(nuxt, () => updateRouteRules({ '/blog/**': { isr: 30 } }))

    expect(nuxt.options.routeRules).toEqual({
      '/blog/**': { cache: { swr: true, maxAge: 60 }, headers: { 'x-blog': 'yes' }, isr: 30 },
    })
  })

  it('resolves without a server', async () => {
    const nuxt = createMockNuxt()
    await expect(runWithNuxtContext(nuxt, () => updateRouteRules({ '/**': { swr: 10 } }))).resolves.toBeUndefined()
    expect(nuxt.options.routeRules).toEqual({ '/**': { cache: { swr: true, maxAge: 10 } } })
  })

  it('applies the rules to a running server and re-resolves its routes', async () => {
    const nitro = createMockNitro({ '/_nuxt/**': { headers: { 'cache-control': 'immutable' } } })
    const nuxt = createMockNuxt(nitro)

    await runWithNuxtContext(nuxt, () => updateRouteRules({ '/blog/**': { swr: 3600, appMiddleware: ['auth'] } }))

    expect(nitro.updateConfig).toHaveBeenCalledTimes(1)
    expect(nitro.options.routeRules).toEqual({
      '/_nuxt/**': { headers: { 'cache-control': 'immutable' } },
      '/blog/**': { cache: { swr: true, maxAge: 3600 }, appMiddleware: { auth: true } },
    })
    expect(nitro.routing.sync).toHaveBeenCalledTimes(1)
  })

  it('keeps the rules of the patterns it does not write', async () => {
    const nitro = createMockNitro({ '/_nuxt/**': { headers: { 'cache-control': 'immutable' } } })
    const nuxt = createMockNuxt(nitro)

    await runWithNuxtContext(nuxt, () => updateRouteRules({ '/blog/**': { swr: 60 } }))
    await runWithNuxtContext(nuxt, () => updateRouteRules({ '/docs/**': { isr: 30 } }))

    expect(nitro.options.routeRules).toMatchObject({
      '/_nuxt/**': { headers: { 'cache-control': 'immutable' } },
      '/blog/**': { cache: { swr: true, maxAge: 60 } },
      '/docs/**': { isr: 30 },
    })
  })

  it('lets a later write win over an earlier one for the same key', async () => {
    const nuxt = createMockNuxt()

    await runWithNuxtContext(nuxt, () => updateRouteRules({ '/blog/**': { swr: 60, isr: 30 } }))
    await runWithNuxtContext(nuxt, () => updateRouteRules({ '/blog/**': { swr: true } }))

    expect(nuxt.options.routeRules).toEqual({ '/blog/**': { cache: { swr: true }, isr: 30 } })
  })

  it('keeps the application cache when a module only supplies a shorthand', async () => {
    const nitro = createMockNitro({})
    const nuxt = createMockNuxt(nitro)

    await runWithNuxtContext(nuxt, () => writeRouteRules(nuxt, 'app', { '/cached': { cache: { maxAge: 120, swr: false } } }))
    await runWithNuxtContext(nuxt, () => updateRouteRules({ '/cached': { swr: 60 } }))

    expect(nitro.options.routeRules['/cached']).toEqual({ cache: { maxAge: 120, swr: false } })
  })

  it('keeps a composed cache over a configured shorthand captured before the server', async () => {
    const nuxt = createMockNuxt()
    nuxt.options.routeRules = { '/cached': { swr: 60 } }
    await runWithNuxtContext(nuxt, () => writeRouteRules(nuxt, 'app', { '/cached': { cache: { maxAge: 120 } } }))

    const nitro = createMockNitro(normalizeRouteRules(nuxt.options.routeRules))
    ;(nuxt as unknown as { _nitro: Record<string, any> })._nitro = nitro
    await runWithNuxtContext(nuxt, () => writeRouteRules(nuxt, 'app', { '/cached': { cache: { maxAge: 120 } } }))

    expect(nitro.options.routeRules['/cached'].cache.maxAge).toBe(120)
  })

  it('blends a shorthand into the cache it is written with', async () => {
    const nuxt = createMockNuxt()

    await runWithNuxtContext(nuxt, () => updateRouteRules({ '/blog/**': { swr: 60, cache: { group: 'blog' } } }))

    expect(nuxt.options.routeRules['/blog/**']).toEqual({ cache: { group: 'blog', swr: true, maxAge: 60 } })
  })

  it('lets a later shorthand win over the cache of an earlier write', async () => {
    const nuxt = createMockNuxt()

    await runWithNuxtContext(nuxt, () => updateRouteRules({ '/docs/**': { cache: { maxAge: 120, swr: false } } }))
    await runWithNuxtContext(nuxt, () => updateRouteRules({ '/docs/**': { swr: 60 } }))

    expect(nuxt.options.routeRules['/docs/**']).toEqual({ cache: { swr: true, maxAge: 60 } })
  })

  it('writes to the server of the nuxt it is given, not the ambient one', async () => {
    const ambientNitro = createMockNitro({})
    const ambient = createMockNuxt(ambientNitro)
    const nitro = createMockNitro({})
    const nuxt = createMockNuxt(nitro)

    await runWithNuxtContext(ambient, () => writeRouteRules(nuxt, 'module', { '/blog/**': { swr: 60 } }))
    expect(nitro.updateConfig).toHaveBeenCalledTimes(1)
    expect(ambientNitro.updateConfig).not.toHaveBeenCalled()
    expect(ambient.options.routeRules).toEqual({})

    const plain = createMockNuxt()
    await runWithNuxtContext(ambient, () => writeRouteRules(plain, 'module', { '/docs/**': { isr: 30 } }))
    expect(ambientNitro.updateConfig).not.toHaveBeenCalled()
    expect(plain.options.routeRules).toEqual({ '/docs/**': { isr: 30 } })
  })

  it('keeps a rule another writer added to a pattern it does not write', async () => {
    const nitro = createMockNitro({})
    const nuxt = createMockNuxt(nitro)

    await runWithNuxtContext(nuxt, () => updateRouteRules({ '/old': { headers: { 'x-old': 'yes' } } }))
    nitro.options.routeRules['/old'] = { ...nitro.options.routeRules['/old'], redirect: { to: '/new', status: 301 } }

    await runWithNuxtContext(nuxt, () => updateRouteRules({ '/other': { isr: 30 } }))

    expect(nitro.options.routeRules['/old']).toMatchObject({
      headers: { 'x-old': 'yes' },
      redirect: { to: '/new', status: 301 },
    })
  })

  it('keeps a module rule when the app stops supplying its own for the pattern', async () => {
    const nitro = createMockNitro({ '/moved': { redirect: { to: '/old', status: 301 } } })
    const nuxt = createMockNuxt(nitro)

    await runWithNuxtContext(nuxt, () => writeRouteRules(nuxt, 'app', { '/moved': { headers: { 'x-page': 'moved' } } }))
    await runWithNuxtContext(nuxt, () => updateRouteRules({ '/moved': { prerender: true } }))
    await runWithNuxtContext(nuxt, () => writeRouteRules(nuxt, 'app', {}))

    expect(nitro.options.routeRules['/moved']).toEqual({
      redirect: { to: '/old', status: 301 },
      prerender: true,
    })
  })
})
