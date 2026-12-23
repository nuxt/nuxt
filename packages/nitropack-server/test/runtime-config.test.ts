import { rollup } from 'rollup'
import type { Plugin } from 'rollup'
import { describe, expect, it, vi } from 'vitest'

import { withDiagnosticsAsync } from '../../../test/capture-console.ts'
import { getRuntimeConfigSchemaModule, runtimeConfigPlugin } from '../src/runtime-config.ts'

vi.mock('#nitro-internal-virtual/app-config', () => ({ appConfig: {} }))
const resolved = vi.hoisted(() => ({ config: {} as object, buildTimeValues: { 'app.buildId': 'build-id' } as Record<string, string> }))
vi.mock('#internal/nuxt/runtime-config-schema', () => ({ default: { p: { apiSecret: 's' } }, runtimeConfig: { apiSecret: '' }, skipEnvPaths: ['app.buildId'], get buildTimeValues () { return resolved.buildTimeValues } }))
vi.mock('nuxt/internal/runtime-config', () => ({ createRuntimeConfig: vi.fn(() => () => resolved.config) }))

const RUNTIME_CONFIG = '/nuxt/nitropack-server/dist/runtime/runtime-config'
const NITRO_CONFIG = '/project/node_modules/nitropack/dist/runtime/internal/config.mjs'
const SERVED_RUNTIME_CONFIG = '/nuxt/nitropack-server/dist/runtime/served-runtime-config'
const SERVED_NITRO_RUNTIME = '/nuxt/nitropack-server/dist/runtime/served-nitro-runtime'

async function bundle (modules: Record<string, string>, strict?: boolean) {
  const virtual: Plugin = {
    name: 'virtual',
    resolveId: (id, importer) => {
      if (id === SERVED_RUNTIME_CONFIG || id === SERVED_NITRO_RUNTIME) { return { id, external: true } }
      const resolved = id.startsWith('./') && importer ? importer.replace(/[^/]+$/, id.slice(2)) : id
      return resolved in modules ? resolved : undefined
    },
    load: id => modules[id],
  }
  const build = await rollup({
    input: 'entry',
    external: id => id === RUNTIME_CONFIG,
    plugins: [runtimeConfigPlugin(RUNTIME_CONFIG, { strict, served: { runtimeConfig: SERVED_RUNTIME_CONFIG, nitroRuntime: SERVED_NITRO_RUNTIME } }), virtual],
  })
  try {
    const { output } = await build.generate({ format: 'esm' })
    return output[0].code
  } finally {
    await build.close()
  }
}

describe('runtimeConfigPlugin', () => {
  it('should replace nitro\'s runtime config module', async () => {
    const code = await bundle({
      'entry': `export { useRuntimeConfig, useAppConfig } from ${JSON.stringify(NITRO_CONFIG)}`,
      [NITRO_CONFIG]: [
        `import { applyEnv } from './utils.env.mjs'`,
        `export function useRuntimeConfig () { return applyEnv({}, {}) }`,
        `export function useAppConfig () { return {} }`,
      ].join('\n'),
    }, true)

    expect(code).toContain(`from '${RUNTIME_CONFIG}'`)
    expect(code).not.toContain('applyEnv')
  })

  it('should give nitro\'s internal and preset modules the served runtime config', async () => {
    const NITRO_APP = '/project/node_modules/nitropack/dist/runtime/internal/app.mjs'
    const NITRO_PRESET = '/project/node_modules/nitropack/dist/presets/node/runtime/node-server.mjs'
    const NITRO_INDEX = '/project/node_modules/nitropack/dist/runtime/index.mjs'
    const code = await bundle({
      'entry': [
        `export { mount } from ${JSON.stringify(NITRO_APP)}`,
        `export { listen } from ${JSON.stringify(NITRO_PRESET)}`,
        `export { useRuntimeConfig } from ${JSON.stringify(NITRO_INDEX)}`,
      ].join('\n'),
      [NITRO_APP]: `import { useRuntimeConfig } from './config.mjs'\nexport const mount = () => useRuntimeConfig().app.baseURL`,
      [NITRO_PRESET]: `import { useRuntimeConfig } from 'nitropack/runtime'\nexport const listen = () => useRuntimeConfig().app.baseURL`,
      [NITRO_INDEX]: `export { useRuntimeConfig } from './internal/config.mjs'`,
      [NITRO_CONFIG]: `export function useRuntimeConfig () { return {} }`,
    }, true)

    expect(code).toContain(`import { useRuntimeConfig } from '${SERVED_RUNTIME_CONFIG}'`)
    expect(code).toContain(`from '${SERVED_NITRO_RUNTIME}'`)
    expect(code).toContain(`export { useRuntimeConfig } from '${RUNTIME_CONFIG}'`)
  })

  it('should leave other modules that read the runtime config', async () => {
    const code = await bundle({
      'entry': `export function useRuntimeConfig () { return {} }`,
    })

    expect(code).toContain('useRuntimeConfig')
    expect(code).not.toContain(RUNTIME_CONFIG)
  })

  it('should throw in strict mode when nitro\'s module was not replaced', async () => {
    const error = await withDiagnosticsAsync(() => bundle({ entry: `export const useRuntimeConfig = () => ({})` }, true).catch(error => error), 'NUXT_B9012')
    expect(JSON.stringify({ ...error, message: error.message })).toContain('NUXT_B9012')
  })
})

describe('getRuntimeConfigSchemaModule', () => {
  it('should export the schema and runtime config with null defaults restored', () => {
    const nitro = { options: { runtimeConfig: { token: '', port: 3000, nullable: '', public: {} } } } as any
    const nuxt = { options: { app: { baseURL: '/', buildAssetsDir: '/_nuxt/' }, buildId: 'build-id', runtimeConfig: { app: {}, nullable: null }, experimental: {}, _runtimeConfigSchemas: [{ path: ['token'], node: 's' as const, required: true }] } } as any

    const [schema, runtimeConfig, ...rest] = getRuntimeConfigSchemaModule(nuxt, nitro).split('\n')
    expect(rest.join('\n')).not.toContain('strictPaths')
    expect(JSON.parse(schema!.replace(/^export default /, ''))).toMatchObject({ p: { token: 's', port: 'n', nullable: { o: ['z', 's'] } }, r: ['token'] })
    expect(JSON.parse(runtimeConfig!.replace(/^export const runtimeConfig = /, ''))).toEqual({ token: '', port: 3000, nullable: null, public: {}, app: {} })
    expect(rest).toEqual([
      'export const skipEnvPaths = ["app.buildAssetsDir","app.buildId","app.baseURL"]',
      'export const buildTimeValues = {"app.buildAssetsDir":"/_nuxt/","app.buildId":"build-id","app.baseURL":"/"}',
    ])
  })
})

describe('useRuntimeConfig', () => {
  it('should create the runtime config with the paths of the generated schema module', async () => {
    const { createRuntimeConfig } = await import('nuxt/internal/runtime-config')
    await import('../src/runtime/runtime-config.ts')

    expect(createRuntimeConfig).toHaveBeenCalledWith({ apiSecret: '' }, { p: { apiSecret: 's' } }, undefined, ['app.buildId'], { 'app.buildId': 'build-id' })
  })

  it('should return the resolved config itself while prerendering', async () => {
    const guarded = new Proxy({ public: {} }, {})
    resolved.config = guarded
    vi.stubGlobal('__TEST_PRERENDER__', true)
    try {
      const { useRuntimeConfig } = await import('../src/runtime/runtime-config.ts')
      expect(useRuntimeConfig()).toBe(guarded)
      expect(useRuntimeConfig({ context: {} } as any)).toBe(guarded)
    } finally {
      vi.unstubAllGlobals()
    }
  })
})

describe('served useRuntimeConfig', () => {
  it('should set the built base URL when the runtime config has another', async () => {
    vi.resetModules()
    resolved.config = { app: { baseURL: '/other/', cdnURL: '' }, token: 't' }
    resolved.buildTimeValues = { 'app.baseURL': '/prefix/' }
    const { useRuntimeConfig } = await import('../src/runtime/served-runtime-config.ts')

    expect(useRuntimeConfig()).toEqual({ app: { baseURL: '/prefix/', cdnURL: '' }, token: 't' })
    expect(useRuntimeConfig()).toBe(useRuntimeConfig())
  })

  it('should return the runtime config itself when the base URL is set at runtime', async () => {
    vi.resetModules()
    resolved.config = { app: { baseURL: '/base/' } }
    resolved.buildTimeValues = {}
    const runtimeConfig = await import('../src/runtime/runtime-config.ts')
    const { useRuntimeConfig } = await import('../src/runtime/served-runtime-config.ts')

    expect(useRuntimeConfig()).toBe(runtimeConfig.useRuntimeConfig())
  })
})
