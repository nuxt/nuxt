import process from 'node:process'
import { rollup } from 'rollup'
import type { Plugin } from 'rollup'
import { describe, expect, it, vi } from 'vitest'

import { getRuntimeConfigSchemaModule, runtimeConfigPlugin } from '../src/runtime-config.ts'

vi.mock('#nitro-internal-virtual/app-config', () => ({ appConfig: {} }))
vi.mock('#internal/nuxt/runtime-config-schema', () => ({ default: { p: { apiSecret: 's' } }, skipEnvPaths: ['app.buildId'], buildTimeValues: { 'app.buildId': 'build-id' } }))
const resolved = vi.hoisted(() => ({ config: {} as object }))
vi.mock('nuxt/internal/runtime-config', () => ({ createRuntimeConfig: vi.fn(() => () => resolved.config) }))

const RUNTIME_CONFIG = '/nuxt/nitropack-server/dist/runtime/runtime-config'
const NITRO_CONFIG = '/project/node_modules/nitropack/dist/runtime/internal/config.mjs'

async function bundle (modules: Record<string, string>, strict?: boolean) {
  const virtual: Plugin = {
    name: 'virtual',
    resolveId: id => id in modules ? id : undefined,
    load: id => modules[id],
  }
  const build = await rollup({
    input: 'entry',
    external: id => id === RUNTIME_CONFIG,
    plugins: [runtimeConfigPlugin(RUNTIME_CONFIG, { strict }) as Plugin, virtual],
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

  it('should leave other modules that read the runtime config', async () => {
    const code = await bundle({
      'entry': `export function useRuntimeConfig () { return {} }`,
    })

    expect(code).toContain('useRuntimeConfig')
    expect(code).not.toContain(RUNTIME_CONFIG)
  })

  it('should throw in strict mode when nitro\'s module was not replaced', async () => {
    const error = await bundle({ entry: `export const useRuntimeConfig = () => ({})` }, true).catch(error => error)
    expect(JSON.stringify({ ...error, message: error.message })).toContain('NUXT_B9012')
  })
})

describe('getRuntimeConfigSchemaModule', () => {
  it('should export the schema inferred from the runtime config with the declared schemas applied', () => {
    const nitro = { options: { runtimeConfig: { token: '', port: 3000, public: {} } } } as any
    const nuxt = { options: { app: { baseURL: '/', buildAssetsDir: '/_nuxt/' }, buildId: 'build-id', runtimeConfig: { app: {} }, experimental: {}, _runtimeConfigSchemas: [{ path: ['token'], node: 's' as const, required: true }] } } as any

    const [schema, ...rest] = getRuntimeConfigSchemaModule(nuxt, nitro).split('\n')
    expect(rest.join('\n')).not.toContain('strictPaths')
    expect(JSON.parse(schema!.replace(/^export default /, ''))).toMatchObject({ p: { token: 's', port: 'n' }, r: ['token'] })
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

    expect(createRuntimeConfig).toHaveBeenCalledWith(process.env.RUNTIME_CONFIG, { p: { apiSecret: 's' } }, undefined, ['app.buildId'], { 'app.buildId': 'build-id' })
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
