import process from 'node:process'
import { describe, expect, it, vi, beforeEach, afterEach } from 'vitest'

const runtimeConfig = {
  nitro: { envPrefix: 'NUXT_' },
  app: { baseURL: '/', buildAssetsDir: '/_nuxt/', buildId: 'build-id', cdnURL: '' },
  apiSecret: 'secret',
  public: { site: 'a' },
}

const skipEnvPaths = ['app.buildAssetsDir', 'app.buildId']
const buildTimeValues: Record<string, string> = {
  'app.buildAssetsDir': '/_nuxt/',
  'app.buildId': 'build-id',
}

vi.mock('#internal/nuxt/runtime-config-constants', () => ({ skipEnvPaths, buildTimeValues }))

async function load (env: Record<string, string>) {
  process.env.RUNTIME_CONFIG = JSON.stringify(runtimeConfig)
  for (const [name, value] of Object.entries(env)) {
    process.env[name] = value
  }
  vi.resetModules()
  return await import('../src/runtime/runtime-config-thin.ts')
}

const warnings = () => vi.mocked(console.warn).mock.calls.flat().join('\n')

describe('the thin runtime config wrapper', () => {
  beforeEach(() => {
    vi.spyOn(console, 'warn').mockImplementation(() => {})
    delete process.env.NITRO_ENV_PREFIX
  })

  afterEach(() => {
    vi.unstubAllEnvs()
    vi.mocked(console.warn).mockRestore()
    for (const name of Object.keys(process.env)) {
      if (name.startsWith('NUXT_') || name.startsWith('NITRO_')) {
        delete process.env[name]
      }
    }
  })

  it('keeps the values the build fixed on the shared config', async () => {
    const wrapper = await load({ NUXT_APP_BUILD_ID: 'runtime-override', NUXT_APP_BUILD_ASSETS_DIR: '/assets/' })
    // nitropack froze the shared config, so the wrapper pins a copy of it
    expect(wrapper.useRuntimeConfig().app.buildId).toBe('build-id')
    expect(wrapper.useRuntimeConfig().app.buildAssetsDir).toBe('/_nuxt/')
  })

  it('keeps the values the build fixed on a per-event config, in place', async () => {
    const wrapper = await load({ NUXT_APP_BUILD_ID: 'runtime-override' })
    const event = { context: {} } as any
    const config = wrapper.useRuntimeConfig(event)
    expect(config.app.buildId).toBe('build-id')
    // nitro caches the per-event config on the event, and the wrapper pins that same object
    expect(event.context.nitro.runtimeConfig).toBe(config)
    expect(Object.isFrozen(config)).toBe(false)
  })

  it('applies every other key the way nitropack does', async () => {
    const wrapper = await load({
      NUXT_API_SECRET: 'from-env',
      NUXT_PUBLIC: '{"site":"b","extra":{"nested":1}}',
    })
    const config = wrapper.useRuntimeConfig()
    expect(config.apiSecret).toBe('from-env')
    expect(config.public).toEqual({ site: 'b', extra: { nested: 1 } })
  })

  it('reports an ignored variable once, however many times the config is read', async () => {
    const wrapper = await load({ NUXT_APP_BUILD_ASSETS_DIR: '/assets/' })
    wrapper.useRuntimeConfig()
    wrapper.useRuntimeConfig({ context: {} } as any)
    wrapper.useRuntimeConfig({ context: {} } as any)
    expect(warnings().match(/NUXT_E8021/g)).toHaveLength(1)
    expect(warnings()).toContain('`NUXT_APP_BUILD_ASSETS_DIR` is set to `/assets/`')
  })

  it('pins a value nitro read from the NITRO_ prefix', async () => {
    const wrapper = await load({ NITRO_APP_BUILD_ID: 'runtime-override' })
    expect(wrapper.useRuntimeConfig().app.buildId).toBe('build-id')
    expect(warnings()).toContain('`NITRO_APP_BUILD_ID`')
    expect(warnings()).not.toContain('NUXT_E8022')
  })

  it('pins a value nitro read through a custom `envPrefix`', async () => {
    process.env.RUNTIME_CONFIG = JSON.stringify({ ...runtimeConfig, nitro: { envPrefix: 'CUSTOM_' } })
    process.env.CUSTOM_APP_BUILD_ID = 'runtime-override'
    vi.resetModules()
    const wrapper = await import('../src/runtime/runtime-config-thin.ts')
    expect(wrapper.useRuntimeConfig().app.buildId).toBe('build-id')
    expect(warnings()).toContain('`CUSTOM_APP_BUILD_ID`')
  })

  it('pins a value nitro read from an ancestor object variable', async () => {
    const wrapper = await load({ NUXT_APP: '{"buildId":"runtime-override","buildAssetsDir":"/assets/","cdnURL":"https://cdn.example.com/"}' })
    const config = wrapper.useRuntimeConfig()
    expect(config.app.buildId).toBe('build-id')
    expect(config.app.buildAssetsDir).toBe('/_nuxt/')
    // a key of the object the build did not set still applies
    expect(config.app.cdnURL).toBe('https://cdn.example.com/')
    expect(warnings()).toContain('`NUXT_APP` is set to `runtime-override`')
  })

  it('reports a value the runtime config declares itself, once per server', async () => {
    process.env.RUNTIME_CONFIG = JSON.stringify({ ...runtimeConfig, app: { ...runtimeConfig.app, buildAssetsDir: '/assets/' } })
    vi.resetModules()
    const wrapper = await import('../src/runtime/runtime-config-thin.ts')

    expect(wrapper.useRuntimeConfig().app.buildAssetsDir).toBe('/assets/')
    wrapper.useRuntimeConfig({ context: {} } as any)
    wrapper.useRuntimeConfig({ context: {} } as any)
    expect(warnings().match(/NUXT_E8022/g)).toHaveLength(1)
  })

  it('keeps the default export reading the pinned config', async () => {
    const wrapper = await load({ NUXT_APP_BUILD_ID: 'runtime-override' })
    expect(wrapper.default.app.buildId).toBe('build-id')
    expect(wrapper.default.apiSecret).toBe('secret')
    // nitro's other exports are passed through by `export *`
    expect((wrapper as Record<string, any>).useAppConfig()).toEqual({ fromAppConfig: true })
  })
})
