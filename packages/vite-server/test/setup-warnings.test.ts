import { describe, expect, it, vi } from 'vitest'
import type { DevServerHandler, Nuxt, ServerHandler } from '@nuxt/schema'
import { logger, runWithNuxtContext } from '@nuxt/kit'
import { bundlerDiagnostics, createServerBuild, kServerApi } from '@nuxt/kit/internal'

import { bundle } from '../src/index.ts'

function createNuxt (options: { _prepare?: boolean, dev?: boolean, test?: boolean, misconfiguredClientBuild?: boolean, ssr?: boolean, features?: Nuxt['options']['features'], _layers?: Nuxt['options']['_layers'], serverHandlers?: ServerHandler[], devServerHandlers?: DevServerHandler[] } = {}): Nuxt {
  return {
    options: {
      _prepare: false,
      dev: false,
      test: false,
      _layers: [],
      rootDir: '/app',
      srcDir: '/app/app',
      buildDir: '/app/.nuxt',
      appDir: '/app/node_modules/nuxt/dist/app',
      alias: {},
      dir: {},
      app: { baseURL: '/', buildAssetsDir: '/_nuxt/' },
      vite: {
        build: {},
        $client: options.misconfiguredClientBuild
          ? { build: { outDir: '/app/dist', rolldownOptions: { input: '/app/app.vue' } } }
          : undefined,
        plugins: [],
      },
      nitro: {},
      features: {},
      experimental: { appManifest: false },
      runtimeConfig: { app: {} },
      ssr: true,
      plugins: [],
      devServer: { errorChannel: '/__nuxt_dev__/error' },
      serverHandlers: [],
      devServerHandlers: [],
      _rendererPlugins: [],
      routeRules: {},
      prerender: {},
      build: { templates: [] },
      ...options,
    },
    vfs: {},
    buildOutputs: {},
    _rendererPlugins: [],
    hook: () => {},
    callHook: () => Promise.resolve(),
  } as unknown as Nuxt
}

async function warningsFrom (options: Parameters<typeof createNuxt>[0] = {}) {
  const nuxt = createNuxt(options)
  nuxt.serverBuild = createServerBuild(nuxt.options)
  const loggerWarnings = vi.spyOn(logger, 'warn').mockImplementation(() => {})
  const clientOutDir = vi.spyOn(bundlerDiagnostics, 'NUXT_B7024').mockImplementation(() => ({}) as any)
  const clientInput = vi.spyOn(bundlerDiagnostics, 'NUXT_B7025').mockImplementation(() => ({}) as any)
  try {
    await runWithNuxtContext(nuxt, () => bundle(nuxt))
    const diagnostics = [...clientOutDir.mock.calls, ...clientInput.mock.calls].map(([params]) => JSON.stringify(params))
    return [...loggerWarnings.mock.calls.flat(), ...diagnostics].join('\n')
  } finally {
    loggerWarnings.mockRestore()
    clientOutDir.mockRestore()
    clientInput.mockRestore()
  }
}

describe('warnings about the build', () => {
  it('reports the build a project gets', async () => {
    const warnings = await warningsFrom({ misconfiguredClientBuild: true })

    expect(warnings).toContain('`@nuxt/vite-server` is experimental.')
    expect(warnings).toContain('"publicDir":"/app/.output/public"')
    expect(warnings).toContain('"input":"\\"/app/app.vue\\""')
  })

  it('stays quiet during `nuxt prepare`', async () => {
    expect(await warningsFrom({ _prepare: true, misconfiguredClientBuild: true })).toBe('')
  })

  it('stays quiet while `@nuxt/test-utils` reads the Vite config', async () => {
    expect(await warningsFrom({ test: true, misconfiguredClientBuild: true })).toBe('')
  })

  it('reports the server handlers it does not serve', async () => {
    const served = nuxtHandler({ route: '/api/served', handler: '/app/served.ts' })

    expect(await warningsFrom({ serverHandlers: [served] })).not.toContain('Unsupported')
    expect(await warningsFrom({
      serverHandlers: [
        served,
        nuxtHandler({ route: '/api/middleware', middleware: true, handler: '/app/middleware.ts' }),
        { route: '/api/plain', handler: '/app/plain.ts' },
      ],
    })).toContain('Unsupported in this build, and ignored: server handlers registered without a `nuxt` variant, server middleware.')
    expect(await warningsFrom({ ssr: false, serverHandlers: [served] })).toContain('Unsupported in this build, and ignored: server routes and server middleware.')
  })

  it('reports only dev server handlers it does not serve', async () => {
    const portable = Object.defineProperty({ route: '/_dev/ok', handler: () => 'ok' }, kServerApi, { value: 'nuxt' })
    expect(await warningsFrom({ dev: true, devServerHandlers: [portable] })).not.toContain('dev server handlers')
    expect(await warningsFrom({ dev: true, devServerHandlers: [{ route: '/_dev/h3', handler: () => 'ok' }] })).toContain('dev server handlers')
  })

  it('disables and reports inlined styles for `ssr: false` builds', async () => {
    const features = { inlineStyles: true } as Nuxt['options']['features']
    const warnings = await warningsFrom({
      ssr: false,
      features,
      _layers: [{ cwd: '/app', config: { rootDir: '/app', features: { inlineStyles: true } } }] as unknown as Nuxt['options']['_layers'],
    })
    expect(features.inlineStyles).toBe(false)
    expect(warnings).toContain('inlined styles (stylesheets are linked instead)')
  })
})

function nuxtHandler (entry: ServerHandler): ServerHandler {
  return Object.defineProperty(entry, kServerApi, { value: 'nuxt' })
}
