import { createHooks } from 'hookable'
import type { Nuxt, ViteConfig as NuxtViteConfig, RsbuildConfig, RsbuildPlugin } from 'nuxt/schema'
import { createServer } from 'vite'
import type { UserConfig as ViteConfig, Plugin as VitePlugin } from 'vite'
import { describe, expect, it, vi } from 'vitest'

import { addAppServerEnvironment, addBuildPlugin, addRsbuildPlugin, addVitePlugin, extendRsbuildConfig, extendRspackConfig, extendViteConfig, extendWebpackConfig } from '../src/build.ts'
import { runWithNuxtContext } from '../src/context.ts'
import { kitDiagnostics } from '../src/diagnostics/kit-api.ts'

function createMockNuxt (dev: boolean, build = false) {
  const hooks = createHooks()
  return {
    hooks,
    hook: hooks.hook,
    callHook: hooks.callHook,
    options: {
      dev,
      build,
      vite: { mode: dev ? 'development' : 'production' },
    },
  } as unknown as Nuxt
}

async function addPlugins (nuxt: Nuxt, plugins: VitePlugin[], options?: Parameters<typeof addVitePlugin>[1]) {
  const config: ViteConfig = { plugins: [], environments: { client: {}, ssr: {} } }
  runWithNuxtContext(nuxt, () => addVitePlugin(plugins, options))
  await nuxt.callHook('vite:extend', { config } as any)
  return config.plugins as VitePlugin[]
}

function environment (name: string, consumer = name === 'client' ? 'client' : 'server') {
  return { name, config: { consumer }, getTopLevelConfig: () => ({ command: 'build', mode: 'production' }) } as any
}

function appliesTo (plugin: VitePlugin, name: string, consumer?: string) {
  return plugin.applyToEnvironment!(environment(name, consumer))
}

describe('addVitePlugin', () => {
  it('should add plugins to the top-level plugin array', async () => {
    const plugins = await addPlugins(createMockNuxt(true), [{ name: 'a' }, { name: 'b' }])
    expect(plugins.map(p => p.name)).toEqual(['a', 'b'])
  })

  it('should only skip `build: false` plugins outside development', async () => {
    expect(await addPlugins(createMockNuxt(true), [{ name: 'a' }], { build: false })).toHaveLength(1)
    expect(await addPlugins(createMockNuxt(false), [{ name: 'a' }], { build: false })).toHaveLength(0)
  })

  it('should only skip `dev: false` plugins in development', async () => {
    expect(await addPlugins(createMockNuxt(true), [{ name: 'a' }], { dev: false })).toHaveLength(0)
    expect(await addPlugins(createMockNuxt(false), [{ name: 'a' }], { dev: false })).toHaveLength(1)
  })

  it('should scope isomorphic plugins to the app environments', async () => {
    const [plugin] = await addPlugins(createMockNuxt(true), [{ name: 'a' }])
    expect(await appliesTo(plugin!, 'client')).toBe(true)
    expect(await appliesTo(plugin!, 'ssr')).toBe(true)
    expect(await appliesTo(plugin!, 'nitro')).toBe(false)
  })

  it('should scope single-environment plugins to their environment', async () => {
    const [clientOnly] = await addPlugins(createMockNuxt(true), [{ name: 'a' }], { server: false })
    expect(await appliesTo(clientOnly!, 'client')).toBe(true)
    expect(await appliesTo(clientOnly!, 'ssr')).toBe(false)

    const [serverOnly] = await addPlugins(createMockNuxt(true), [{ name: 'b' }], { client: false })
    expect(await appliesTo(serverOnly!, 'ssr')).toBe(true)
    expect(await appliesTo(serverOnly!, 'client')).toBe(false)
    expect(await appliesTo(serverOnly!, 'nitro')).toBe(false)
  })

  it('should scope server plugins to the app server environments the server builder names', async () => {
    const withAppServerEnvironment = () => {
      const nuxt = createMockNuxt(true)
      nuxt._appServerEnvironments = new Set(['worker'])
      return nuxt
    }

    const [isomorphic] = await addPlugins(withAppServerEnvironment(), [{ name: 'a' }])
    expect(await appliesTo(isomorphic!, 'worker')).toBe(true)
    expect(await appliesTo(isomorphic!, 'ssr')).toBe(true)
    expect(await appliesTo(isomorphic!, 'nitro')).toBe(false)

    const [serverOnly] = await addPlugins(withAppServerEnvironment(), [{ name: 'b' }], { client: false })
    expect(await appliesTo(serverOnly!, 'worker')).toBe(true)
    expect(await appliesTo(serverOnly!, 'nitro')).toBe(false)

    const [clientOnly] = await addPlugins(withAppServerEnvironment(), [{ name: 'c' }], { server: false })
    expect(await appliesTo(clientOnly!, 'worker')).toBe(false)
    expect(await appliesTo(clientOnly!, 'client')).toBe(true)
  })

  it('should scope server plugins to environments declared with addAppServerEnvironment', async () => {
    const withOg = () => {
      const nuxt = createMockNuxt(true)
      runWithNuxtContext(nuxt, () => addAppServerEnvironment('og'))
      return nuxt
    }

    const [isomorphic] = await addPlugins(withOg(), [{ name: 'a' }])
    expect(await appliesTo(isomorphic!, 'og')).toBe(true)
    expect(await appliesTo(isomorphic!, 'nitro')).toBe(false)
    const [serverOnly] = await addPlugins(withOg(), [{ name: 'b' }], { client: false })
    expect(await appliesTo(serverOnly!, 'og')).toBe(true)
    const [clientOnly] = await addPlugins(withOg(), [{ name: 'c' }], { server: false })
    expect(await appliesTo(clientOnly!, 'og')).toBe(false)
  })

  it('should record the import protection choice of an app server environment', () => {
    const nuxt = createMockNuxt(true)
    runWithNuxtContext(nuxt, () => {
      addAppServerEnvironment('protected')
      addAppServerEnvironment('unprotected', { importProtection: false })
    })
    expect([...nuxt._appServerEnvironments!]).toEqual(['protected', 'unprotected'])
    expect(Object.fromEntries(nuxt._appServerEnvironmentOptions!)).toEqual({ protected: {}, unprotected: { importProtection: false } })

    // a later declaration without the option keeps the earlier choice
    addAppServerEnvironment('unprotected', {}, nuxt)
    expect(nuxt._appServerEnvironmentOptions!.get('unprotected')).toEqual({ importProtection: false })
    addAppServerEnvironment('unprotected', { importProtection: true }, nuxt)
    expect(nuxt._appServerEnvironmentOptions!.get('unprotected')).toEqual({ importProtection: true })
  })

  it('should refuse to declare the client environment as an app server environment', () => {
    expect(() => addAppServerEnvironment('client', {}, createMockNuxt(true))).toThrow(expect.objectContaining({ code: 'NUXT_B8030' }))
  })

  it('should refuse to turn off import protection for ssr', () => {
    expect(() => addAppServerEnvironment('ssr', { importProtection: false }, createMockNuxt(true))).toThrow(expect.objectContaining({ code: 'NUXT_B8031' }))
    expect(() => addAppServerEnvironment('ssr', {}, createMockNuxt(true))).not.toThrow()
  })

  it('should install plugins with `env` only in the named environments', async () => {
    const [plugin] = await addPlugins(createMockNuxt(true), [{ name: 'a' }], { env: ['nitro', 'client'] })
    expect(await appliesTo(plugin!, 'nitro')).toBe(true)
    expect(await appliesTo(plugin!, 'client')).toBe(true)
    expect(await appliesTo(plugin!, 'ssr')).toBe(false)

    const [single] = await addPlugins(createMockNuxt(true), [{ name: 'b' }], { env: 'ssr' })
    expect(await appliesTo(single!, 'ssr')).toBe(true)
    expect(await appliesTo(single!, 'client')).toBe(false)
  })

  it('should combine `env` with the `server` and `client` options by consumer', async () => {
    const [serverOnly] = await addPlugins(createMockNuxt(true), [{ name: 'a' }], { env: ['client', 'ssr', 'og'], client: false })
    expect(await appliesTo(serverOnly!, 'client')).toBe(false)
    expect(await appliesTo(serverOnly!, 'ssr')).toBe(true)
    expect(await appliesTo(serverOnly!, 'og')).toBe(true)

    const [clientOnly] = await addPlugins(createMockNuxt(true), [{ name: 'b' }], { env: ['client', 'ssr', 'preview'], server: false })
    expect(await appliesTo(clientOnly!, 'client')).toBe(true)
    expect(await appliesTo(clientOnly!, 'preview', 'client')).toBe(true)
    expect(await appliesTo(clientOnly!, 'ssr')).toBe(false)
  })

  it('should compose `env` with a plugin own applyToEnvironment', async () => {
    const [plugin] = await addPlugins(createMockNuxt(true), [
      { name: 'a', applyToEnvironment: env => env.config.consumer === 'server' },
    ], { env: ['client', 'og'] })
    expect(await appliesTo(plugin!, 'og')).toBe(true)
    expect(await appliesTo(plugin!, 'client')).toBe(false)
    expect(await appliesTo(plugin!, 'ssr')).toBe(false)
  })

  it('should respect a plugin own applyToEnvironment within the allowed environments', async () => {
    const plugins = await addPlugins(createMockNuxt(true), [
      { name: 'ssr-only', applyToEnvironment: env => env.name === 'ssr' },
      { name: 'replaced', applyToEnvironment: () => [{ name: 'replacement' }] },
    ])
    expect(await appliesTo(plugins[0]!, 'client')).toBe(false)
    expect(await appliesTo(plugins[0]!, 'ssr')).toBe(true)
    expect(await appliesTo(plugins[0]!, 'nitro')).toBe(false)
    expect(await appliesTo(plugins[1]!, 'client')).toEqual([{ name: 'replacement' }])
    expect(await appliesTo(plugins[1]!, 'nitro')).toBe(false)
  })

  it('should preserve plugin hooks, metadata and apply', async () => {
    const configureServer = vi.fn()
    const transform = vi.fn()
    const devtools = { setup: vi.fn() }
    const plugins = await addPlugins(createMockNuxt(true), [
      { name: 'a', apply: 'serve', configureServer, transform, devtools, api: { hello: 'world' } } as VitePlugin,
    ])

    const plugin = plugins[0] as VitePlugin & { devtools?: unknown }
    expect(plugin.name).toBe('a')
    expect(plugin.apply).toBe('serve')
    expect(plugin.configureServer).toBe(configureServer)
    expect(plugin.transform).toBe(transform)
    expect(plugin.devtools).toBe(devtools)
    expect(plugin.api).toEqual({ hello: 'world' })
  })

  it('should preserve the enforce of added plugins', async () => {
    const plugins = await addPlugins(createMockNuxt(false), [
      { name: 'normal' },
      { name: 'first', enforce: 'pre' },
      { name: 'last', enforce: 'post' },
    ])
    expect(plugins.map(p => [p.name, p.enforce])).toEqual([
      ['normal', undefined],
      ['first', 'pre'],
      ['last', 'post'],
    ])
  })

  it('should fall back to the default enforce for plugins that declare none', async () => {
    expect((await addPlugins(createMockNuxt(false), [{ name: 'a' }, { name: 'b', enforce: 'post' }], { prepend: true })).map(p => p.enforce)).toEqual(['pre', 'post'])
    expect((await addPlugins(createMockNuxt(false), [{ name: 'a' }, { name: 'b', enforce: 'pre' }], { server: false })).map(p => p.enforce)).toEqual(['post', 'pre'])
  })

  it('should prepend plugins when prepend: true', async () => {
    const nuxt = createMockNuxt(false)
    const config: ViteConfig = { plugins: [], environments: { client: {}, ssr: {} } }

    runWithNuxtContext(nuxt, () => {
      addVitePlugin([{ name: 'first' }], { prepend: true })
      addVitePlugin([{ name: 'second' }], { client: false, prepend: true })
    })
    await nuxt.callHook('vite:extend', { config } as any)

    expect((config.plugins as VitePlugin[]).map(p => p.name)).toEqual(['second', 'first'])
  })

  it('should append plugins when prepend is not set', async () => {
    const nuxt = createMockNuxt(false)
    const config: ViteConfig = { plugins: [], environments: { client: {}, ssr: {} } }

    runWithNuxtContext(nuxt, () => {
      addVitePlugin([{ name: 'first' }])
      addVitePlugin([{ name: 'second' }], { client: false })
    })
    await nuxt.callHook('vite:extend', { config } as any)

    expect((config.plugins as VitePlugin[]).map(p => p.name)).toEqual(['first', 'second'])
  })

  describe('without the environment API', () => {
    it('should add isomorphic plugins as-is', async () => {
      const nuxt = createMockNuxt(true)
      const config: ViteConfig = { plugins: [] }
      const plugin: VitePlugin = { name: 'a' }

      runWithNuxtContext(nuxt, () => addVitePlugin([plugin]))
      await nuxt.callHook('vite:extend', { config } as any)

      expect(config.plugins).toHaveLength(1)
      expect(config.plugins![0]).toBe(plugin)
    })

    it('should inject single-environment plugins per environment', async () => {
      const nuxt = createMockNuxt(true)
      const config: ViteConfig = { plugins: [] }
      const clientOnly: VitePlugin = { name: 'client-only' }

      runWithNuxtContext(nuxt, () => addVitePlugin([clientOnly], { server: false }))
      await nuxt.callHook('vite:extend', { config } as any)
      expect(config.plugins).toEqual([])

      const ssrConfig: NuxtViteConfig = { plugins: [] }
      await nuxt.callHook('vite:extendConfig', ssrConfig, { isServer: true, isClient: false })
      expect(ssrConfig.plugins).toEqual([])

      const clientConfig: NuxtViteConfig = { plugins: [] }
      await nuxt.callHook('vite:extendConfig', clientConfig, { isServer: false, isClient: true })
      expect(clientConfig.plugins).toEqual([clientOnly])
    })

    it('should keep injecting plugins with both `client: false` and `server: false` into both builds', async () => {
      const nuxt = createMockNuxt(true)
      const plugin: VitePlugin = { name: 'both-false' }

      runWithNuxtContext(nuxt, () => addVitePlugin([plugin], { client: false, server: false }))
      await nuxt.callHook('vite:extend', { config: { plugins: [] } } as any)

      for (const env of [{ isServer: true, isClient: false }, { isServer: false, isClient: true }]) {
        const config: NuxtViteConfig = { plugins: [] }
        await nuxt.callHook('vite:extendConfig', config, env)
        expect(config.plugins).toEqual([plugin])
      }
    })

    it('should map `env` to the client and server builds and warn about other names', async () => {
      const nuxt = createMockNuxt(true)
      const config: ViteConfig = { plugins: [] }
      const plugin: VitePlugin = { name: 'named' }
      const report = vi.spyOn(kitDiagnostics, 'NUXT_B8032').mockImplementation(() => ({}) as any)

      runWithNuxtContext(nuxt, () => addVitePlugin([plugin], { env: ['ssr', 'og'] }))
      await nuxt.callHook('vite:extend', { config } as any)
      expect(config.plugins).toEqual([])
      expect(report).toHaveBeenCalledWith({ environments: '`og`' })
      report.mockRestore()

      const ssrConfig: NuxtViteConfig = { plugins: [] }
      await nuxt.callHook('vite:extendConfig', ssrConfig, { isServer: true, isClient: false })
      expect(ssrConfig.plugins).toEqual([plugin])

      const clientConfig: NuxtViteConfig = { plugins: [] }
      await nuxt.callHook('vite:extendConfig', clientConfig, { isServer: false, isClient: true })
      expect(clientConfig.plugins).toEqual([])
    })
  })

  it('should run server-level hooks and expose metadata on a real vite server', async () => {
    const nuxt = createMockNuxt(true)
    let mounted = false
    const devtools = { setup: vi.fn() }
    const plugins = await addPlugins(nuxt, [
      {
        name: 'hub',
        devtools,
        configureServer (server) {
          mounted = true
          server.middlewares.use('/__devtools/', (_req, res) => res.end('{"ok":true}'))
        },
      } as VitePlugin,
      { name: 'build-only', apply: 'build' },
    ])

    const server = await createServer({ logLevel: 'silent', configFile: false, server: { middlewareMode: true }, plugins })
    const names = server.config.plugins.map(p => p.name)
    const body = await new Promise((resolve) => {
      const res = { end: resolve, setHeader () {}, getHeader () {}, writeHead () {} }
      server.middlewares({ url: '/__devtools/', method: 'GET', headers: {} } as any, res as any, () => resolve('<not mounted>'))
    })
    await server.close()

    expect(mounted).toBe(true)
    expect(body).toBe('{"ok":true}')
    expect((server.config.plugins.find(p => p.name === 'hub') as any)?.devtools).toBe(devtools)
    expect(names).not.toContain('build-only')
  })
})

describe('rsbuild build utilities', () => {
  const plugin = (name: string): RsbuildPlugin => ({ name, setup () {} })

  it('extends the Rsbuild config', async () => {
    const nuxt = createMockNuxt(false, true)
    runWithNuxtContext(nuxt, () => {
      extendRsbuildConfig((config) => {
        config.mode = 'none'
      })
      extendRsbuildConfig(() => {
        throw new Error('should not be called in production')
      }, { build: false })
    })

    const config: RsbuildConfig = {}
    await nuxt.callHook('rsbuild:config', config)
    expect(config.mode).toBe('none')
  })

  it('adds Rsbuild plugins globally or to a single environment', async () => {
    const nuxt = createMockNuxt(false, true)
    runWithNuxtContext(nuxt, () => {
      addRsbuildPlugin(plugin('shared'))
      addRsbuildPlugin(() => [plugin('first')], { prepend: true })
      addRsbuildPlugin(plugin('client'), { server: false })
      addRsbuildPlugin(plugin('server'), { client: false })
      addRsbuildPlugin(plugin('nowhere'), { client: false, server: false })
    })

    const config: RsbuildConfig = { environments: { client: {}, ssr: {} } }
    await nuxt.callHook('rsbuild:config', config)
    expect((config.plugins as RsbuildPlugin[]).map(p => p.name)).toEqual(['first', 'shared'])
    expect((config.environments!.client!.plugins as RsbuildPlugin[]).map(p => p.name)).toEqual(['client'])
    expect((config.environments!.ssr!.plugins as RsbuildPlugin[]).map(p => p.name)).toEqual(['server'])
  })

  it('adds server Rsbuild plugins to declared app server environments', async () => {
    const nuxt = createMockNuxt(false, true)
    runWithNuxtContext(nuxt, () => {
      addAppServerEnvironment('og')
      addRsbuildPlugin(plugin('shared'))
      addRsbuildPlugin(plugin('server'), { client: false })
      addRsbuildPlugin(plugin('client'), { server: false })
    })

    const config: RsbuildConfig = { environments: { client: {}, ssr: {}, og: {} } }
    await nuxt.callHook('rsbuild:config', config)
    expect((config.plugins as RsbuildPlugin[]).map(p => p.name)).toEqual(['shared'])
    expect((config.environments!.ssr!.plugins as RsbuildPlugin[]).map(p => p.name)).toEqual(['server'])
    expect((config.environments!.og!.plugins as RsbuildPlugin[]).map(p => p.name)).toEqual(['server'])
    expect((config.environments!.client!.plugins as RsbuildPlugin[]).map(p => p.name)).toEqual(['client'])
  })

  it('adds Rsbuild plugins with `env` to the named environments only', async () => {
    const nuxt = createMockNuxt(false, true)
    runWithNuxtContext(nuxt, () => {
      addRsbuildPlugin(plugin('named'), { env: ['og', 'missing'] })
      addRsbuildPlugin(plugin('server-only'), { env: ['client', 'worker'], client: false })
    })

    const config: RsbuildConfig = { environments: { client: {}, ssr: {}, og: {}, worker: { output: { target: 'node' } } } }
    await nuxt.callHook('rsbuild:config', config)
    expect(config.plugins).toBeUndefined()
    expect((config.environments!.og!.plugins as RsbuildPlugin[]).map(p => p.name)).toEqual(['named'])
    expect((config.environments!.worker!.plugins as RsbuildPlugin[]).map(p => p.name)).toEqual(['server-only'])
    expect(config.environments!.client!.plugins).toBeUndefined()
    expect(config.environments!.ssr!.plugins).toBeUndefined()
  })

  it('uses the root Rsbuild target for environments that set none', async () => {
    const nuxt = createMockNuxt(false, true)
    runWithNuxtContext(nuxt, () => {
      addRsbuildPlugin(plugin('client-only'), { env: 'worker', server: false })
      addRsbuildPlugin(plugin('server-only'), { env: 'worker', client: false })
    })

    const config: RsbuildConfig = { output: { target: 'node' }, environments: { client: {}, ssr: {}, worker: {} } }
    await nuxt.callHook('rsbuild:config', config)
    expect((config.environments!.worker!.plugins as RsbuildPlugin[]).map(p => p.name)).toEqual(['server-only'])
  })

  it('keeps an Rsbuild environment named `server` apart from `ssr`', async () => {
    const nuxt = createMockNuxt(false, true)
    nuxt._appServerBuildName = 'ssr'
    const seen: string[] = []
    runWithNuxtContext(nuxt, () => {
      extendRspackConfig((config) => { seen.push(`ssr:${config.name}`) }, { env: 'ssr' })
      extendRspackConfig((config) => { seen.push(`server:${config.name}`) }, { env: 'server' })
    })

    await nuxt.callHook('rspack:config', [{ name: 'client' }, { name: 'ssr' }, { name: 'server', target: 'node' }] as any)
    expect(seen).toEqual(['ssr:ssr', 'server:server'])
  })

  it('keeps a `server` environment apart for an object-form Rsbuild builder without SSR', async () => {
    const nuxt = createMockNuxt(false, true)
    nuxt.options.builder = { bundle: async () => {} }
    nuxt._appServerBuildName = 'ssr'
    const seen: string[] = []
    runWithNuxtContext(nuxt, () => {
      extendRspackConfig((config) => { seen.push(`all:${config.name}`) })
      extendRspackConfig((config) => { seen.push(`server:${config.name}`) }, { env: 'server' })
    })

    await nuxt.callHook('rspack:config', [{ name: 'client' }, { name: 'server', target: 'node' }] as any)
    expect(seen).toEqual(['all:client', 'server:server'])
  })

  it('maps `env: ssr` to the server config of the rspack builder', async () => {
    const nuxt = createMockNuxt(false, true)
    const seen: string[] = []
    runWithNuxtContext(nuxt, () => {
      extendRspackConfig((config) => { seen.push(`named:${config.name}`) }, { env: 'ssr' })
    })

    await nuxt.callHook('rspack:config', [{ name: 'client' }, { name: 'server', target: 'node' }] as any)
    expect(seen).toEqual(['named:server'])
  })

  it('applies server Rspack config to declared app server environments of the Rsbuild builder', async () => {
    const nuxt = createMockNuxt(false, true)
    const seen: string[] = []
    runWithNuxtContext(nuxt, () => {
      addAppServerEnvironment('og')
      extendRspackConfig((config) => { seen.push(`all:${config.name}`) })
      extendRspackConfig((config) => { seen.push(`server:${config.name}`) }, { client: false })
      extendRspackConfig((config) => { seen.push(`client:${config.name}`) }, { server: false })
      extendRspackConfig((config) => { seen.push(`named:${config.name}`) }, { env: ['ssr', 'preview'] })
    })

    await nuxt.callHook('rspack:config', [{ name: 'client' }, { name: 'ssr' }, { name: 'og' }, { name: 'preview', target: 'web' }] as any)
    expect(seen).toEqual([
      'all:ssr', 'all:og', 'all:client',
      'server:ssr', 'server:og',
      'client:client',
      'named:ssr', 'named:preview',
    ])
  })

  it('maps `env: ssr` to the server config of webpack', async () => {
    const nuxt = createMockNuxt(false, true)
    const seen: string[] = []
    runWithNuxtContext(nuxt, () => {
      addAppServerEnvironment('og')
      extendWebpackConfig((config) => { seen.push(`all:${config.name}`) })
      extendWebpackConfig((config) => { seen.push(`named:${config.name}`) }, { env: 'ssr' })
    })

    await nuxt.callHook('webpack:config', [{ name: 'client' }, { name: 'server' }] as any)
    expect(seen).toEqual(['all:server', 'all:client', 'named:server'])
  })

  it('does not add an environment for a plugin scoped to an environment that does not exist', async () => {
    const nuxt = createMockNuxt(false, true)
    runWithNuxtContext(nuxt, () => addRsbuildPlugin(plugin('server'), { client: false }))

    const config: RsbuildConfig = { environments: { client: {} } }
    await nuxt.callHook('rsbuild:config', config)
    expect(config.environments).toEqual({ client: {} })
  })

  it('prefers Rspack plugins over Rsbuild plugins', async () => {
    const nuxt = createMockNuxt(false, true)
    const rspackPlugin = { apply () {} }
    runWithNuxtContext(nuxt, () => {
      addBuildPlugin({ rsbuild: () => plugin('both'), rspack: () => rspackPlugin })
      addBuildPlugin({ rsbuild: () => plugin('rsbuild') })
    })

    const rsbuildConfig: RsbuildConfig = {}
    await nuxt.callHook('rsbuild:config', rsbuildConfig)
    const rspackConfigs = [{ name: 'client', plugins: [] }, { name: 'ssr', plugins: [] }]
    await nuxt.callHook('rspack:config', rspackConfigs as any)

    expect((rsbuildConfig.plugins as RsbuildPlugin[]).map(p => p.name)).toEqual(['rsbuild'])
    expect(rspackConfigs.map(c => c.plugins.length)).toEqual([1, 1])
  })
})

describe('build: false guard', () => {
  const cases = [
    {
      name: 'extendWebpackConfig',
      register: (fn: () => void) => extendWebpackConfig(fn as never, { build: false }),
      trigger: (nuxt: Nuxt) => nuxt.callHook('webpack:config', [{ name: 'client' }] as never),
    },
    {
      name: 'extendRspackConfig',
      register: (fn: () => void) => extendRspackConfig(fn as never, { build: false }),
      trigger: (nuxt: Nuxt) => nuxt.callHook('rspack:config', [{ name: 'client' }] as never),
    },
    {
      name: 'extendRsbuildConfig',
      register: (fn: () => void) => extendRsbuildConfig(fn as never, { build: false }),
      trigger: (nuxt: Nuxt) => nuxt.callHook('rsbuild:config', {} as RsbuildConfig),
    },
    {
      name: 'extendViteConfig',
      register: (fn: () => void) => extendViteConfig(fn as never, { build: false }),
      trigger: (nuxt: Nuxt) => nuxt.callHook('vite:extend', { config: {} as ViteConfig } as never),
    },
  ]

  it.each(cases)('$name only skips build: false callbacks outside development', async ({ register, trigger }) => {
    const callCount = async (dev: boolean) => {
      const nuxt = createMockNuxt(dev)
      const fn = vi.fn()
      runWithNuxtContext(nuxt, () => register(fn))
      await trigger(nuxt)
      return fn.mock.calls.length
    }

    expect(await callCount(true)).toBe(1)
    expect(await callCount(false)).toBe(0)
  })
})
