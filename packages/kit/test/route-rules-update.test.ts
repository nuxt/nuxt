import type { Nuxt } from '@nuxt/schema'
import { describe, expect, it, vi } from 'vitest'

import { withDiagnosticsAsync } from '../../../test/capture-console.ts'
import { runWithNuxtContext } from '../src/context.ts'
import { bundlerDiagnostics } from '../src/diagnostics/bundler.ts'
import { normalizeRouteRules } from '../src/internal/route-rules.ts'
import { writeRouteRules } from '../src/internal/route-rules-update.ts'
import { updateRouteRules } from '../src/nitro.ts'
import type { NitroRouteConfig } from '../src/nitro-types.ts'

function createMockNuxt (nitro?: Record<string, any>) {
  return {
    options: { routeRules: {}, app: { baseURL: '/' } },
    hook: vi.fn(),
    callHook: vi.fn(),
    _nitro: nitro,
  } as unknown as Nuxt
}

function createMockNitro (routeRules: Record<string, Record<string, any>>, majorVersion = 3) {
  const nitro: Record<string, any> = {
    meta: { majorVersion },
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

  it('lets a later cache opt-out win over the shorthand of an earlier write', async () => {
    const nitro = createMockNitro({})
    const nuxt = createMockNuxt(nitro)

    await runWithNuxtContext(nuxt, () => updateRouteRules({ '/account/**': { swr: 60 } }))
    await runWithNuxtContext(nuxt, () => updateRouteRules({ '/account/**': { cache: false } }))

    expect(nitro.options.routeRules['/account/**'].cache).toBe(false)
  })

  it('merges a later cache over the shorthand of an earlier write', async () => {
    const nuxt = createMockNuxt()

    await runWithNuxtContext(nuxt, () => updateRouteRules({ '/docs/**': { swr: 60 } }))
    await runWithNuxtContext(nuxt, () => updateRouteRules({ '/docs/**': { cache: { maxAge: 5, swr: false } } }))
    await runWithNuxtContext(nuxt, () => updateRouteRules({ '/docs/**': { cache: { group: 'docs' } } }))

    expect(nuxt.options.routeRules['/docs/**']).toEqual({ cache: { maxAge: 5, swr: false, group: 'docs' } })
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

  it('renames a redirect `statusCode` to `status` on a running Nitro v3 server and warns', async () => {
    const warn = vi.spyOn(bundlerDiagnostics, 'NUXT_B7026').mockImplementation(() => ({}) as any)
    try {
      const nitro = createMockNitro({ '/kept': { redirect: { to: '/x', status: 302 } } })
      const nuxt = createMockNuxt(nitro)

      await runWithNuxtContext(nuxt, () => updateRouteRules({
        '/legacy': { redirect: { to: '/new', statusCode: 301 } },
        '/kept': { redirect: { to: '/y', statusCode: 301 } },
        '/both': { redirect: { to: '/z', status: 308, statusCode: 301 } } as NitroRouteConfig,
      }))

      expect(nitro.options.routeRules['/legacy'].redirect).toEqual({ to: '/new', status: 301 })
      expect(nitro.options.routeRules['/kept'].redirect).toEqual({ to: '/y', status: 301 })
      expect(nitro.options.routeRules['/both'].redirect).toEqual({ to: '/z', status: 308 })
      expect(warn).toHaveBeenCalledExactlyOnceWith({ count: 3, routes: '`/legacy`\n  - `/kept`\n  - `/both`', nitro2: false })
    } finally {
      warn.mockRestore()
    }
  })

  it('lets a later `statusCode` win over an earlier `status` and warns once per write that sets it', async () => {
    const warn = vi.spyOn(bundlerDiagnostics, 'NUXT_B7026').mockImplementation(() => ({}) as any)
    try {
      const nitro = createMockNitro({})
      const nuxt = createMockNuxt(nitro)

      await runWithNuxtContext(nuxt, () => updateRouteRules({ '/moved': { redirect: { to: '/x', status: 302 } } }))
      await runWithNuxtContext(nuxt, () => updateRouteRules({ '/moved': { redirect: { to: '/y', statusCode: 301 } } }))
      await runWithNuxtContext(nuxt, () => updateRouteRules({ '/moved': { headers: { 'x-moved': '1' } } }))

      expect(nitro.options.routeRules['/moved'].redirect).toEqual({ to: '/y', status: 301 })
      expect(warn).toHaveBeenCalledOnce()
    } finally {
      warn.mockRestore()
    }
  })

  it('renames a `statusCode` written before the server started, without warning again', async () => {
    const warn = vi.spyOn(bundlerDiagnostics, 'NUXT_B7026').mockImplementation(() => ({}) as any)
    try {
      const nuxt = createMockNuxt()
      await runWithNuxtContext(nuxt, () => updateRouteRules({ '/early': { redirect: { to: '/x', statusCode: 301 } } }))

      const nitro = createMockNitro({ '/configured': { redirect: { to: '/c', statusCode: 302 } } })
      ;(nuxt as unknown as { _nitro: Record<string, any> })._nitro = nitro
      await runWithNuxtContext(nuxt, () => updateRouteRules({
        '/early': { headers: { 'x-early': '1' } },
        '/configured': { headers: { 'x-configured': '1' } },
      }))

      expect(nitro.options.routeRules['/early'].redirect).toEqual({ to: '/x', status: 301 })
      expect(nitro.options.routeRules['/configured'].redirect).toEqual({ to: '/c', status: 302 })
      expect(warn).not.toHaveBeenCalled()
    } finally {
      warn.mockRestore()
    }
  })

  it('does not warn about `statusCode` on a Nuxt 4 host with the legacy Nitro config', async () => {
    const warn = vi.spyOn(bundlerDiagnostics, 'NUXT_B7026').mockImplementation(() => ({}) as any)
    try {
      const nitro = createMockNitro({})
      const nuxt = createMockNuxt(nitro)
      Object.assign(nuxt, { _version: '4.4.0' })
      for (const nitroLegacy of [true, { config: true }, { h3: true }]) {
        Object.assign(nuxt.options, { nitroLegacy })
        await runWithNuxtContext(nuxt, () => updateRouteRules({ '/legacy': { redirect: { to: '/new', statusCode: 301 } } }))
      }

      expect(nitro.options.routeRules['/legacy'].redirect).toEqual({ to: '/new', status: 301 })
      expect(warn).not.toHaveBeenCalled()

      Object.assign(nuxt.options, { nitroLegacy: { config: false } })
      await runWithNuxtContext(nuxt, () => updateRouteRules({ '/legacy': { redirect: { to: '/new', statusCode: 301 } } }))
      expect(warn).toHaveBeenCalledExactlyOnceWith({ count: 1, routes: '`/legacy`', nitro2: true })
    } finally {
      warn.mockRestore()
    }
  })

  it('leaves a redirect `statusCode` for a running Nitro v2 server', async () => {
    const nitro = createMockNitro({}, 2)
    nitro.updateConfig = vi.fn((config: Record<string, any>) => {
      nitro.options.routeRules = config.routeRules
    })
    const nuxt = createMockNuxt(nitro)

    await runWithNuxtContext(nuxt, () => updateRouteRules({ '/legacy': { redirect: { to: '/new', statusCode: 301 } } }))

    expect(nitro.options.routeRules['/legacy'].redirect).toEqual({ to: '/new', statusCode: 301 })
  })

  it('rejects a key the route-rule matchers do not support once there is a server', async () => {
    await withDiagnosticsAsync(async () => {
      for (const majorVersion of [2, 3]) {
        const nitro = createMockNitro({ '/reports/**': { appMiddleware: { auth: true } } }, majorVersion)
        const nuxt = createMockNuxt(nitro)

        for (const route of ['/reports/{.public}%2B', '/reports/{.public}+']) {
          await expect(runWithNuxtContext(nuxt, () => updateRouteRules({ [route]: { appMiddleware: { auth: false } } })), `${route} (nitro ${majorVersion})`).rejects.toThrow(route)
          expect(() => runWithNuxtContext(nuxt, () => writeRouteRules(nuxt, 'app', { [route]: { appMiddleware: { auth: false } } })), `${route} (nitro ${majorVersion})`).toThrow(route)
        }

        expect(nitro.updateConfig).not.toHaveBeenCalled()
        await runWithNuxtContext(nuxt, () => updateRouteRules({ '/reports/public': { appMiddleware: { auth: false } } }))
        expect(Object.keys(nitro.options.routeRules)).toEqual(['/reports/**', '/reports/public'])
      }
    }, ['NUXT_B4035', 'NUXT_B4035', 'NUXT_B4031', 'NUXT_B4031', 'NUXT_B4035', 'NUXT_B4035', 'NUXT_B4031', 'NUXT_B4031'])
  })

  it('checks a key written to a running server in the pattern syntax of its Nitro version', async () => {
    const nitro2 = createMockNitro({}, 2)
    await runWithNuxtContext(createMockNuxt(nitro2), () => updateRouteRules({ '/reports/*/public': { ssr: false } }))
    expect(Object.keys(nitro2.options.routeRules)).toEqual(['/reports/*/public'])

    const nitro3 = createMockNitro({}, 3)
    await withDiagnosticsAsync(async () => {
      await expect(runWithNuxtContext(createMockNuxt(nitro3), () => updateRouteRules({ '/reports/*/public': { ssr: false } }))).rejects.toThrow('/reports/*/public')
    }, 'NUXT_B4030')
    expect(nitro3.updateConfig).not.toHaveBeenCalled()
  })
})
