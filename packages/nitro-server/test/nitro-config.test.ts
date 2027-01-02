import { existsSync, mkdirSync, mkdtempSync, realpathSync, writeFileSync } from 'node:fs'
import { mkdtemp, readFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { describe, expect, it, onTestFinished, vi } from 'vitest'
import { dirname, isAbsolute, join, resolve } from 'pathe'
import { directoryToURL, loadNuxt, updateRuntimeConfig, writeTypes } from '@nuxt/kit'
import { useServerBuild } from '@nuxt/kit/internal'
import { z } from 'zod'
import { createNitro } from 'nitro/builder'
import type { Nuxt, NuxtConfig } from '@nuxt/schema'
import type { Nitro, NitroConfig } from 'nitro/types'
import { resolveModulePath } from 'exsolve'
import { defu } from 'defu'
import { withDiagnosticsAsync } from '../../../test/capture-console.ts'
import { nitroBuildDiagnostics } from '../src/diagnostics.ts'
import { RUNTIME_CONFIG_SCHEMA_ID } from '../src/runtime-config.ts'
import { distDir } from '../src/utils.ts'
import { resolveNitroRuntimeConfig } from '../src/options.ts'

const fixtureDir = resolve(import.meta.dirname, '../../../test/fixtures/minimal')

const serverReplacements = (nuxt: Nuxt) => ({
  'process.env.NODE_ENV': '"production"',
  '__VUE_OPTIONS_API__': String(!!nuxt.options.vue.optionsApi),
  '__VUE_PROD_DEVTOOLS__': 'false',
  '__VUE_PROD_HYDRATION_MISMATCH_DETAILS__': 'false',
  'import.meta.test': 'false',
})

const loadSchemaModule = (nitro: Nitro): Promise<{ default: Record<string, any>, runtimeConfig: Record<string, any>, strictPaths?: string[], skipEnvPaths: string[], buildTimeValues: Record<string, string> }> =>
  import(`data:text/javascript,${encodeURIComponent((nitro.options.virtual[RUNTIME_CONFIG_SCHEMA_ID] as () => string)())}`)

const asNuxtMajor = (major: number) => (_options: unknown, nuxt: Nuxt) => {
  nuxt._version = `${major}.0.0`
  if (major === 4) {
    useServerBuild(nuxt).buildsSeparately = true
  }
}

const asNitroViteEnvironment = (_options: unknown, nuxt: Nuxt) => {
  useServerBuild(nuxt).buildsSeparately = false
}

const findH3RuntimePlugin = (nitroConfig: NitroConfig) => ([nitroConfig.rollupConfig!.plugins].flat() as Array<{ name?: string, resolveId: { handler: (id: string) => string | undefined | Promise<string | undefined> } }>)
  .find(plugin => plugin?.name === 'nuxt:nitro:h3-v1-runtime')

async function findViteH3RuntimePlugin (nuxt: Nuxt) {
  const config = { environments: { ssr: {}, client: {} }, plugins: [] }
  await nuxt.callHook('vite:extend', { nuxt, config } as any)
  return (config.plugins.flat() as Array<{ name?: string, applyToEnvironment: (environment: { name: string }) => boolean, resolveId: (id: string, importer?: string) => string | undefined }>)
    .find(plugin => plugin?.name === 'nuxt:nitro:h3-v1-runtime')
}

function h3Entry (major: '1' | '2') {
  if (major === '2') {
    return resolveModulePath('h3', { from: import.meta.url })
  }
  const dir = join(mkdtempSync(join(tmpdir(), 'nitro-h3-v1-')), 'node_modules/h3')
  mkdirSync(join(dir, 'dist'), { recursive: true })
  writeFileSync(join(dir, 'package.json'), JSON.stringify({ name: 'h3', version: '1.15.11', exports: { '.': { types: './dist/index.d.ts', import: './dist/index.mjs', require: './dist/index.cjs' } } }))
  writeFileSync(join(dir, 'dist/index.mjs'), '')
  return join(dir, 'dist/index.mjs')
}

async function withTsConfigs (overrides: NuxtConfig) {
  const buildDir = await mkdtemp(join(tmpdir(), 'nitro-server-tsconfig-'))
  onTestFinished(() => rm(buildDir, { recursive: true, force: true }))
  return withNitro({ ...overrides, buildDir, typesDir: buildDir }, async (_nitro, _nitroConfig, nuxt) => {
    await writeTypes(nuxt)
    const readPaths = async (name: string): Promise<Record<string, string[]>> => JSON.parse(await readFile(join(buildDir, name), 'utf8')).compilerOptions.paths
    const [server, app, shared] = await Promise.all(['tsconfig.server.json', 'tsconfig.app.json', 'tsconfig.shared.json'].map(readPaths))
    return { buildDir, server: server!, app: app!, shared: shared!, serverDeclaration: await readFile(join(buildDir, 'nuxt.server.d.ts'), 'utf8') }
  })
}

const hasBundledVuePlugin = (nitroConfig: NitroConfig) => (nitroConfig.rollupConfig!.plugins as Array<{ name?: string }>).some(plugin => plugin?.name === 'nuxt:bundled-vue')

async function withNitro<T> (overrides: NuxtConfig, fn: (nitro: Nitro, nitroConfig: NitroConfig, nuxt: Nuxt) => T | Promise<T>) {
  let nitroConfig: NitroConfig | undefined
  let nitro: Nitro | undefined
  const nuxt = await loadNuxt({
    cwd: fixtureDir,
    dev: overrides.dev,
    ready: true,
    overrides: {
      ...overrides,
      _nitroMajor: 3,
      hooks: {
        'nitro:config' (config) {
          nitroConfig = config
        },
        'nitro:init' (_nitro) {
          nitro = _nitro
        },
      },
    },
  })
  try {
    return await fn(nitro!, nitroConfig!, nuxt)
  } finally {
    await nuxt.close()
  }
}

describe('nitro config', () => {
  it('infers the prerenderer\'s runtime config schema from its own runtime config', async () => {
    await withNitro({ runtimeConfig: { assets: { dir: 'public' } } }, async (nitro) => {
      const prerenderer = {
        options: {
          ...nitro.options,
          runtimeConfig: { ...nitro.options.runtimeConfig, assets: { dir: ['public', 'layers/shared/public'] } },
          virtual: { ...nitro.options.virtual },
        },
        routing: nitro.routing,
      } as unknown as Nitro
      await nitro.hooks.callHook('prerender:init', prerenderer)

      expect((await loadSchemaModule(nitro)).default.p.assets).toEqual({ p: { dir: 's' } })
      expect((await loadSchemaModule(prerenderer)).default.p.assets).toEqual({ p: { dir: { a: 's' } } })
    })
  }, 60_000)

  it.for([
    [4, 4, ['apiSecret']],
    [4, 5, undefined],
    [5, 5, undefined],
  ] as const)('emits the strict runtime config paths of a Nuxt %i app with `compatibilityVersion: %i`', async ([major, compatibilityVersion, strictPaths]) => {
    const schemaModule = (_options: unknown, nuxt: Nuxt) => {
      nuxt._version = `${major}.0.0`
      ;(nuxt.options.future as { compatibilityVersion: number }).compatibilityVersion = compatibilityVersion
      updateRuntimeConfig({ moduleToken: z.string().default('token') })
    }
    await withNitro({ modules: [schemaModule], runtimeConfig: { apiSecret: z.string().default('secret') } as NuxtConfig['runtimeConfig'] }, async (nitro) => {
      const { default: schema, strictPaths: emitted } = await loadSchemaModule(nitro)
      expect(Object.keys(schema.p)).toEqual(expect.arrayContaining(['apiSecret', 'moduleToken']))
      expect(emitted).toEqual(strictPaths)
    })
  })

  it.for([true, false])('registers routes at the root for a relative `app.baseURL` when static is %s', async (isStatic) => {
    await withNitro({ app: { baseURL: './' }, nitro: { static: isStatic } }, (nitro, _nitroConfig, nuxt) => {
      expect(nuxt.options.app.baseURL).toBe('./')
      expect(nitro.options.baseURL).toBe('/')
      expect(nitro.routing.routeRules.routes.map(route => route.route)).toContain('/**')
    })
  })

  it('emits the runtime config paths whose environment variables the build sets', async () => {
    await withNitro({ experimental: { runtimeBaseURL: false } }, async (nitro, _nitroConfig, nuxt) => {
      const { skipEnvPaths, buildTimeValues } = await loadSchemaModule(nitro)
      expect(skipEnvPaths).toEqual(['app.buildAssetsDir', 'app.buildId', 'app.baseURL'])
      expect(buildTimeValues).toEqual({
        'app.buildAssetsDir': nuxt.options.app.buildAssetsDir,
        'app.buildId': nuxt.options.runtimeConfig.app.buildId,
        'app.baseURL': '/',
      })
    })
    await withNitro({ experimental: { runtimeBaseURL: true } }, async (nitro) => {
      const { skipEnvPaths, buildTimeValues } = await loadSchemaModule(nitro)
      expect(skipEnvPaths).toEqual(['app.buildAssetsDir', 'app.buildId'])
      expect(buildTimeValues).not.toHaveProperty('app.baseURL')
    })
  })

  it.for([
    { payloadExtraction: 'client' as const, expected: true },
    { payloadExtraction: false, expected: false },
  ])('renders cached payloads at runtime only when payload extraction is enabled ($payloadExtraction)', async ({ payloadExtraction, expected }) => {
    await withNitro({ experimental: { payloadExtraction }, routeRules: { '/**': { swr: 60 } } }, async (_nitro, nitroConfig) => {
      const rendererConfig = nitroConfig.virtual!['nuxt/internal/renderer-config'] as () => Promise<string>
      expect(await rendererConfig()).toContain(`export const NUXT_RUNTIME_PAYLOAD_EXTRACTION = ${expected}`)
    })
  })

  it('emits valid rest-of-path URLPatterns for noScripts wildcard rules', async () => {
    await withNitro({ routeRules: { '/foo/*': { noScripts: true }, '/scripted/*': { ssr: true } } }, async (_nitro, nitroConfig) => {
      const rendererConfig = nitroConfig.virtual!['nuxt/internal/renderer-config'] as () => Promise<string>
      const code = await rendererConfig()
      const patterns: string[] = JSON.parse(/^export const NUXT_NO_SCRIPTS_PATTERNS = (.+)$/m.exec(code)![1]!)

      expect(patterns).toEqual(['/foo{/*}?'])
      const pattern = new URLPattern({ pathname: patterns[0] })
      expect(pattern.test('https://example.com/foo')).toBe(true)
      expect(pattern.test('https://example.com/foo/')).toBe(true)
      expect(pattern.test('https://example.com/foo/bar')).toBe(true)
      expect(pattern.test('https://example.com/foo/bar/baz')).toBe(true)
      expect(pattern.test('https://example.com/foobar')).toBe(false)
      expect(pattern.test('https://example.com/scripted/bar')).toBe(false)
    })
  }, 60_000)

  it('emits noScripts patterns for the rules that apply to a GET request', async () => {
    const routeRules = {
      '/foo': { noScripts: true },
      'GET /foo': { noScripts: false },
      'GET /bar': { noScripts: true },
      'POST /baz': { noScripts: true },
    }
    await withNitro({ routeRules }, async (_nitro, nitroConfig) => {
      const rendererConfig = nitroConfig.virtual!['nuxt/internal/renderer-config'] as () => Promise<string>
      const code = await rendererConfig()
      expect(JSON.parse(/^export const NUXT_NO_SCRIPTS_PATTERNS = (.+)$/m.exec(code)![1]!)).toEqual(['/bar{/}?'])
    })
  }, 60_000)

  it.for([
    { renderJsonPayloads: undefined, files: ['_payload.json'], nuxt4: false },
    { renderJsonPayloads: false, files: ['_payload.json'], nuxt4: false },
    { renderJsonPayloads: false, files: ['_payload.json', '_payload.js'], nuxt4: true },
  ])('applies the rules of a route to its payload urls (renderJsonPayloads: $renderJsonPayloads, nuxt4: $nuxt4)', async ({ renderJsonPayloads, files, nuxt4 }) => {
    const experimental = (renderJsonPayloads === undefined ? {} : { renderJsonPayloads }) as NuxtConfig['experimental']
    await withDiagnosticsAsync(() => withNitro({
      experimental,
      modules: nuxt4 ? [asNuxtMajor(4)] : [],
      routeRules: { '/**': { isr: 60 }, '/account': { isr: false }, '/admin': { redirect: '/login' } },
    }, async (nitro) => {
      await nitro.hooks.callHook('build:before', nitro)
      for (const page of ['account', 'admin']) {
        expect(Object.keys(nitro.options.routeRules).filter(key => key.startsWith(`/${page}/`)).sort()).toEqual(files.map(file => `/${page}/${file}`).sort())
      }
      for (const file of files) {
        expect(nitro.options.routeRules[`/account/${file}`]).toMatchObject({ isr: false })
        expect(nitro.options.routeRules[`/admin/${file}`]).toMatchObject({ redirect: { to: '/login' } })
      }
    }), renderJsonPayloads === false ? 'NUXT_B5030' : [])
  })

  it('passes the server replacements to nitro as `replace` with a separate server build', async () => {
    await withNitro({ builder: 'webpack' }, (_nitro, nitroConfig, nuxt) => {
      expect(nitroConfig.replace).toMatchObject(serverReplacements(nuxt))
    })
  })

  it('leaves the server replacements to the vite `define` with the nitro vite environment', async () => {
    await withNitro({ modules: [asNitroViteEnvironment] }, (_nitro, nitroConfig) => {
      expect(nitroConfig.replace).not.toHaveProperty('__VUE_PROD_DEVTOOLS__')
    })
  })

  it('passes the server replacements to nitro as `replace` on a Nuxt 4 host', async () => {
    await withNitro({ modules: [asNuxtMajor(4)] }, (_nitro, nitroConfig, nuxt) => {
      expect(nitroConfig.replace).toMatchObject(serverReplacements(nuxt))
    })
  })

  it.for(['vite', 'webpack'] as const)('passes the server replacements to the prerenderer with the %s builder', async (builder) => {
    await withNitro({ builder }, async (nitro, _nitroConfig, nuxt) => {
      // nitro creates the prerenderer from a copy of this config
      const prerendererConfig: NitroConfig = { ...nitro.options._config }
      await nitro.hooks.callHook('prerender:config', prerendererConfig)
      expect(prerendererConfig.replace).toMatchObject(serverReplacements(nuxt))
    })
  })

  it('bundles the esm-bundler builds of vue in production', async () => {
    await withNitro({ dev: false }, (_nitro, nitroConfig) => {
      expect(hasBundledVuePlugin(nitroConfig)).toBe(true)
    })
    await withNitro({ dev: false, vue: { runtimeCompiler: true } }, (_nitro, nitroConfig) => {
      expect(hasBundledVuePlugin(nitroConfig)).toBe(false)
    })
  })

  it('mocks Vue compiler packages only for vue runtime importers when `vue.runtimeCompiler` is disabled', async () => {
    const compilerPackages = ['estree-walker', '@babel/parser', '@vue/compiler-core', '@vue/compiler-dom', '@vue/compiler-ssr']
    const findVueCompilerMockPlugin = (nitroConfig: NitroConfig) =>
      ([nitroConfig.rollupConfig!.plugins].flat() as Array<{ name?: string, resolveId?: { handler: (id: string, importer?: string) => string | undefined } }>)
        .find(plugin => plugin?.name === 'nuxt:vue-compiler-mock')

    await withNitro({ dev: false }, (_nitro, nitroConfig) => {
      for (const pkg of compilerPackages) {
        expect(nitroConfig.alias).not.toHaveProperty(pkg)
      }
      const plugin = findVueCompilerMockPlugin(nitroConfig)
      expect(plugin).toBeDefined()
      const resolveId = plugin!.resolveId!.handler

      expect(resolveId('@vue/compiler-dom', '/app/node_modules/.pnpm/vue@3.5.0/node_modules/vue/dist/vue.cjs.prod.js')).toMatch(/mocked-exports/)
      expect(resolveId('@vue/compiler-ssr', '/app/node_modules/@vue/server-renderer/dist/server-renderer.cjs.prod.js?commonjs-proxy')).toMatch(/mocked-exports/)
      expect(resolveId('@vue/compiler-dom', '/app/app.vue')).toBeUndefined()
      expect(resolveId('@babel/parser', '/app/server/api/parse.ts')).toBeUndefined()
      expect(resolveId('@vue/compiler-core', '/app/node_modules/@vue/compiler-dom/dist/compiler-dom.cjs.js')).toBeUndefined()
      expect(resolveId('@babel/parser', '/app/node_modules/@vue/compiler-core/dist/compiler-core.cjs.js')).toBeUndefined()
    })

    await withNitro({ dev: false, vue: { runtimeCompiler: true } }, (_nitro, nitroConfig) => {
      expect(findVueCompilerMockPlugin(nitroConfig)).toBeUndefined()
    })
  })

  it.for(['webpack:config', 'rspack:config'] as const)('aliases vue to the esm-bundler build in a client config without `resolve.alias` on `%s`', async (hook) => {
    await withNitro({ vue: { runtimeCompiler: true } }, async (_nitro, _nitroConfig, nuxt) => {
      const configs = [{ name: 'client' }, { name: 'client', resolve: {} }]
      for (const config of configs) {
        await nuxt.callHook(hook, [config] as any)
      }
      expect(configs.map(config => config.resolve)).toEqual([
        { alias: { vue: 'vue/dist/vue.esm-bundler' } },
        { alias: { vue: 'vue/dist/vue.esm-bundler' } },
      ])
    })
  })

  const sourceMounts = {
    root: { driver: 'fs', readOnly: true, base: fixtureDir },
    src: { driver: 'fs', readOnly: true, base: resolve(fixtureDir, 'server') },
  }

  it.for([true, false])('mounts the project sources as read-only kv when dev is %s', async (dev) => {
    await withNitro({ dev }, (nitro) => {
      const mounts = { root: nitro.options.kv.root, src: nitro.options.kv.src }
      if (dev) {
        expect(mounts).toMatchObject(sourceMounts)
      } else {
        expect(mounts).toEqual({ root: undefined, src: undefined })
      }
    })
  })

  it('mounts the project sources as read-only kv in the prerenderer', async () => {
    await withNitro({ dev: false }, async (nitro) => {
      const prerenderer = await createNitro({ ...nitro.options._config, rootDir: nitro.options.rootDir, preset: 'nitro-prerender', logLevel: 0 })
      try {
        expect(prerenderer.options.kv).toMatchObject(sourceMounts)
      } finally {
        await prerenderer.close()
      }
    })
  })

  it('does not inline the dependencies of an absolute `build.transpile` directory', async () => {
    const moduleDir = resolve(fixtureDir, '../workspace-module')
    await withNitro({ dev: false, build: { transpile: [moduleDir, '@nuxt/image'] } }, (nitro) => {
      const noExternals = nitro.options.noExternals as Array<string | RegExp>
      const isNoExternal = (id: string) => noExternals.some(entry => typeof entry === 'string' ? id.includes(entry) : entry.test(id))
      expect(noExternals).toContain('@nuxt/image')
      expect(isNoExternal(`${moduleDir}/src/runtime/server/routes/_ipx.ts`)).toBe(true)
      expect(isNoExternal(`${moduleDir}/node_modules/.pnpm/sharp@0.34.5/node_modules/sharp/lib/index.js`)).toBe(false)
    })
  })

  it.each([
    ['false', false, []],
    ['undefined', undefined, []],
    ['an array', ['my-module', /^my-other-module/], ['my-module', /^my-other-module/]],
  ] as const)('keeps the nuxt `noExternals` entries in dev with `nitro.noExternals` set to %s', async (_name, noExternals, extra) => {
    await withNitro({ dev: true, nitro: { noExternals: noExternals as NitroConfig['noExternals'] } }, (nitro) => {
      const entries = nitro.options.noExternals as Array<string | RegExp>
      expect(entries).toEqual(expect.arrayContaining(['nuxt/dist', distDir, ...extra]))
    })
  })

  it('bundles everything with `nitro.noExternals: true`', async () => {
    await withNitro({ dev: true, nitro: { noExternals: true } }, (nitro) => {
      expect(nitro.options.noExternals).toBe(true)
    })
  })

  it('aliases `@vue/devtools-api` to a resolved path', async () => {
    await withNitro({}, (_nitro, nitroConfig) => {
      const alias = nitroConfig.alias!['@vue/devtools-api']!
      expect(isAbsolute(alias)).toBe(true)
      expect(existsSync(alias)).toBe(true)
      expect(alias).toContain('vue-devtools-stub')
    })
  })

  it('does not include the dev error channel in production builds', async () => {
    await withNitro({ dev: false }, (_nitro, nitroConfig) => {
      const errorChannel = nitroConfig.virtual!['#internal/nuxt/error-channel'] as () => string
      expect(errorChannel()).toBe('export {}')
    })
  })

  it('reports the same typed server routes in dev as in `nuxt prepare`', async () => {
    const serverHandlers = [{ route: '/api/debug', env: 'dev' as const, handler: resolve(fixtureDir, 'server/api/debug.dev.ts') }]
    const getRoutes = (overrides: NuxtConfig) => withNitro({ ...overrides, serverHandlers }, async (_nitro, _config, nuxt) => {
      const routes: Array<{ route?: string, middleware?: boolean }> = []
      await nuxt.callHook('server:routes', routes as any, {} as any)
      return routes.filter(r => !r.middleware).map(r => r.route)
    })
    const devRoutes = await getRoutes({ dev: true })
    expect(devRoutes).toContain('/api/debug')
    expect(devRoutes).toEqual(await getRoutes({ _prepare: true }))
  })

  it('registers the same typed plugins in dev as in `nuxt prepare`', async () => {
    const getPlugins = (overrides: NuxtConfig) => withNitro({ ...overrides, pages: true }, (_nitro, _config, nuxt) => {
      return nuxt.options.plugins.filter(p => typeof p === 'string' || !p._skipTypes).map(p => typeof p === 'string' ? p : p.src)
    })
    const devPlugins = await getPlugins({ dev: true })
    expect(devPlugins).not.toEqual([])
    expect(devPlugins).toEqual(await getPlugins({ _prepare: true }))
  })

  it('excludes sources from server sourcemaps for `nosource`', async () => {
    await withNitro({ sourcemap: { server: 'nosource' } }, (_nitro, nitroConfig) => {
      expect(nitroConfig.rollupConfig!.output!.sourcemapExcludeSources).toBe(true)
    })
  })

  it.for([true, 'hidden'] as const)('leaves `sourcemapExcludeSources` unset for `%s`', async (server) => {
    await withNitro({ sourcemap: { server } }, (_nitro, nitroConfig) => {
      expect(nitroConfig.rollupConfig!.output).not.toHaveProperty('sourcemapExcludeSources')
    })
  })

  it.for(['vite', 'webpack'] as const)('registers the server auto-imports plugin once with the %s builder', async (builder) => {
    await withNitro({ builder }, (_nitro, nitroConfig, nuxt) => {
      const isAutoImportsPlugin = (plugin: unknown) => (plugin as { name?: string } | null)?.name === 'nuxt:server-auto-imports'
      expect([nitroConfig.rollupConfig!.plugins].flat().filter(isAutoImportsPlugin)).toHaveLength(1)
      expect(nuxt.options.vite.plugins?.flat().filter(isAutoImportsPlugin) ?? []).toHaveLength(0)
    })
  })

  it('skips server auto-imports for paths in `nitro.imports.exclude`', async () => {
    await withNitro({ nitro: { imports: { exclude: [/[\\/]excluded[\\/]/, '/skipped/'] } } }, async (_nitro, nitroConfig) => {
      const plugin = [nitroConfig.rollupConfig!.plugins].flat().find(plugin => (plugin as { name?: string } | null)?.name === 'nuxt:server-auto-imports') as {
        transform: ((code: string, id: string) => Promise<{ code: string } | undefined>) | {
          filter?: { id?: { include?: RegExp | RegExp[], exclude?: RegExp | RegExp[] } }
          handler: (code: string, id: string) => Promise<{ code: string } | undefined>
        }
      }
      const runTransform = (code: string, id: string) => {
        if (typeof plugin.transform === 'function') {
          return plugin.transform.call({}, code, id)
        }
        const { filter, handler } = plugin.transform
        const toList = (v?: RegExp | RegExp[]) => v ? (Array.isArray(v) ? v : [v]) : []
        const includes = toList(filter?.id?.include)
        const excludes = toList(filter?.id?.exclude)
        if ((includes.length && !includes.some(r => r.test(id))) || excludes.some(r => r.test(id))) {
          return Promise.resolve(undefined)
        }
        return handler.call({}, code, id)
      }
      const code = 'export default () => useAppConfig()'

      expect(await runTransform(code, join(fixtureDir, 'server/api/hello.ts'))).toBeDefined()
      expect(await runTransform(code, join(fixtureDir, 'server/excluded/hello.ts'))).toBeUndefined()
      expect(await runTransform(code, join(fixtureDir, 'server/skipped/hello.ts'))).toBeUndefined()
      expect(await runTransform(code, `${fixtureDir}\\server\\skipped\\hello.ts`)).toBeUndefined()
    })
  })

  it.for([
    ['tsx', 'function dec<T> () { return (_method: () => unknown) => () => \'decorated\' as T }', '@dec<string>()'],
    ['jsx', 'function dec () { return () => () => \'decorated\' }', '@dec()'],
  ])('lowers decorators in `.%s` server files that contain JSX', async ([ext, declaration, decorator]) => {
    await withNitro({ experimental: { decorators: true } }, async (_nitro, nitroConfig) => {
      const id = join(fixtureDir, `server/api/decorated.${ext}`)
      const babel = [nitroConfig.rollupConfig!.plugins].flat().find((plugin) => {
        const { name, transform } = plugin as { name?: string, transform?: { filter: { id: RegExp } } }
        return name === 'babel' && transform!.filter.id.test(id)
      }) as { transform: { handler: (this: unknown, code: string, id: string) => Promise<{ code: string } | null> } }
      const code = [
        declaration,
        `class Decorated { ${decorator} method () { return 'initial' } }`,
        'export default () => <div>{new Decorated().method()}</div>',
      ].join('\n')

      const result = await babel.transform.handler.call({ error: (error: unknown) => { throw error } }, code, id)
      expect(result!.code).not.toContain(decorator)
      expect(result!.code).toContain('<div>{new Decorated().method()}</div>')
    })
  })

  it('only runs babel on server modules with decorators', async () => {
    await withNitro({ experimental: { decorators: true } }, async (_nitro, nitroConfig) => {
      type BabelPlugin = { name?: string, transform: { handler: (code: string, id: string) => Promise<{ code: string } | null> } }
      const plugins = [nitroConfig.rollupConfig!.plugins].flat().filter(plugin => (plugin as { name?: string } | null)?.name === 'babel') as BabelPlugin[]
      const transform = (index: number, code: string, id: string) => plugins[index]!.transform.handler.call({ error: (e: unknown) => { throw e } }, code, join(fixtureDir, id))

      expect(plugins).toHaveLength(2)
      expect(await transform(0, 'import { a } from "@scope/pkg"\n/** @internal */\nexport const b = /*@__PURE__*/ a("user@example.com")', 'server/utils/a.ts')).toBeNull()
      expect(await transform(1, 'export const C = () => <p title="user@example.com" />', 'server/utils/c.tsx')).toBeNull()
      expect((await transform(0, 'const d = (v: unknown) => v\n@d class E {}', 'server/utils/e.ts'))?.code).not.toContain('@d')
      expect((await transform(0, 'const d = <T>() => (v: T) => v\n@d<string>() class E {}', 'server/utils/f.ts'))?.code).not.toContain('@d')
      expect((await transform(1, 'const d = (v: unknown) => v\n@d class E {}', 'server/utils/e.tsx'))?.code).not.toContain('@d')
    })
  }, 60_000)

  it.for([undefined, true] as const)('forbids nitro from installing dependencies while preparing, even with `deps.install: %s`', async (install) => {
    await withNitro({ _prepare: true, nitro: { deps: { install } } }, (_nitro, nitroConfig) => {
      expect(nitroConfig.deps?.install).toBe(false)
    })
  })

  it('forbids nitro from installing dependencies while preparing, even when a `nitro:config` hook enables it', async () => {
    const enablesInstall = (_options: unknown, nuxt: Nuxt) => {
      nuxt.hook('nitro:config', (config: NitroConfig) => {
        config.deps ??= {}
        config.deps.install = true
      })
    }
    await withNitro({ _prepare: true, modules: [enablesInstall] }, (_nitro, nitroConfig) => {
      expect(nitroConfig.deps?.install).toBe(false)
    })
  })

  it('forbids nitro from installing dependencies while preparing, even through an environment override', async () => {
    const overrides = { $production: { deps: { install: true } }, $development: { deps: { install: true } } }
    await withNitro({ _prepare: true, nitro: overrides as unknown as NitroConfig }, (nitro) => {
      expect(nitro.options.deps?.install).toBe(false)
    })
  })

  it('leaves dependency installation to nitro when it is not preparing', async () => {
    await withNitro({}, (_nitro, nitroConfig) => {
      expect(nitroConfig.deps?.install).toBeUndefined()
    })
  })

  it('shares the `@rspack/core` of the app builder with the nitro `rspack` builder', async () => {
    await withNitro({ builder: 'rspack', nitro: { builder: 'rspack' } }, (nitro, nitroConfig) => {
      const builderRspack = resolveModulePath('@rspack/core', { from: resolveModulePath('@nuxt/rspack-builder', { from: import.meta.url }) })
      expect(nitro.options.builder).toBe('rspack')
      expect(nitroConfig.deps?.paths?.['@rspack/core']).toBe(builderRspack)
      expect(nitroConfig.rolldownConfig).toBeUndefined()
    })
  })

  it('warns that `nitro.builder` is ignored with the nitro vite environment', async () => {
    const report = vi.spyOn(nitroBuildDiagnostics, 'NUXT_B9008').mockImplementation(() => ({}) as any)
    onTestFinished(() => report.mockRestore())
    await withNitro({ modules: [asNitroViteEnvironment], nitro: { builder: 'rspack' } }, (_nitro, nitroConfig) => {
      expect(report).toHaveBeenCalledWith({ builder: 'rspack' })
      expect(nitroConfig.rolldownConfig).toMatchObject({ tsconfig: false })
    })
  })

  it.for([true, false])('registers the renderer handler when buildsSeparately is %s', async (buildsSeparately) => {
    await withNitro({
      modules: [(_options, nuxt) => {
        useServerBuild(nuxt).buildsSeparately = buildsSeparately
      }],
    }, (nitro, nitroConfig) => {
      const handler = buildsSeparately ? 'runtime/handlers/renderer' : 'runtime/handlers/ssr-renderer'
      expect(nitroConfig.renderer).toMatchObject({ handler: resolve(distDir, handler) })
      expect(nitro.options.renderer?.handler).toBe(resolve(distDir, `${handler}.ts`))
      expect((nitroConfig.plugins as string[]).some(plugin => /routed-event/.test(plugin))).toBe(false)
    })
  })

  it('syncs dev handlers added after Nitro is created into routing', async () => {
    await withNitro({ dev: true, modules: [asNitroViteEnvironment] }, (nitro) => {
      expect(nitro.routing.routedMiddleware.routes.some(route => route.data.handler === '#internal/nuxt/dev-assets-404')).toBe(true)
    })
  })

  it.for([4, 5])('resolves `#internal/nuxt/host` to the renderer host of a Nuxt %i app', async (major) => {
    await withNitro({ modules: [asNuxtMajor(major)] }, (_nitro, nitroConfig) => {
      expect(nitroConfig.alias!['#internal/nuxt/host']).toMatch(new RegExp(`runtime/host/nuxt${major}$`))
    })
  })

  it.for([
    [4, false, true],
    [4, true, false],
    [4, undefined, false],
    [5, false, false],
  ] as const)('keeps the arrival request for the error handler on a Nuxt %i host with `inlineErrorRendering: %s`: %s', async ([major, inlineErrorRendering, expected]) => {
    const experimental = { inlineErrorRendering } as NuxtConfig['experimental']
    await withDiagnosticsAsync(() => withNitro({ modules: [asNuxtMajor(major)], experimental }, (_nitro, nitroConfig) => {
      expect((nitroConfig.plugins as string[]).some(plugin => /runtime[\\/]plugins[\\/]arrival-request$/.test(plugin))).toBe(expected)
    }), 'NUXT_B5030')
  })

  it.for([
    [5, true, true, true],
    [5, true, false, false],
    [5, false, true, false],
    [4, true, true, false],
  ] as const)('checks the app config on a Nuxt %i host (dev: %s, schemas: %s): %s', async ([major, dev, schemas, expected]) => {
    const modules = [asNuxtMajor(major), (_options: unknown, nuxt: Nuxt) => {
      if (schemas) {
        nuxt.options._appConfigSchemas = [{ path: ['theme'], node: { p: { dark: 'b' } }, required: false, json: {} }]
      }
    }]
    await withNitro({ dev, modules }, (_nitro, nitroConfig) => {
      expect((nitroConfig.plugins as string[]).some(plugin => /runtime[\\/]plugins[\\/]dev-app-config$/.test(plugin))).toBe(expected)
      expect(typeof nitroConfig.virtual?.['#internal/nuxt/app-config-schema']).toBe(expected ? 'function' : 'undefined')
    })
  })

  it.for([4, 5])('maps the app and project root aliases in the server tsconfig of a Nuxt %i app', async (major) => {
    const buildDir = await mkdtemp(join(tmpdir(), 'nitro-server-tsconfig-'))
    onTestFinished(() => rm(buildDir, { recursive: true, force: true }))
    await withNitro({ buildDir, typesDir: buildDir, modules: [asNuxtMajor(major)] }, async (_nitro, _nitroConfig, nuxt) => {
      await writeTypes(nuxt)
      const paths: Record<string, string[]> = JSON.parse(await readFile(join(buildDir, 'tsconfig.server.json'), 'utf8')).compilerOptions.paths

      for (const alias of ['~', '@']) {
        expect(resolve(buildDir, paths[`${alias}/*`]![0]!)).toBe(join(nuxt.options.srcDir, '*'))
      }
      for (const alias of ['~~', '@@']) {
        expect(resolve(buildDir, paths[`${alias}/*`]![0]!)).toBe(join(nuxt.options.rootDir, '*'))
      }
    })
  })

  it.for([4, 5])('types `h3` in the server program of a Nuxt %i app that depends on `h3` as Nitro\'s h3 with `nitroLegacy.h3`', async (major) => {
    const nitroH3 = dirname(resolveModulePath('h3/package.json', { from: resolveModulePath('nitro/package.json', { from: import.meta.url }) }))
    const dependsOnH3 = (_options: unknown, nuxt: Nuxt) => {
      nuxt._dependencies = new Set([...nuxt._dependencies || [], 'h3'])
    }
    for (const nitroLegacy of [{ h3: true }, { h3: false }]) {
      const tsconfigs = await withTsConfigs({ modules: [asNuxtMajor(major), dependsOnH3], nitroLegacy })
      const h3Path = tsconfigs.server.h3?.[0]
      expect(h3Path && realpathSync(resolve(tsconfigs.buildDir, h3Path))).toBe(nitroLegacy.h3 ? realpathSync(nitroH3) : undefined)
      expect(tsconfigs.app.h3).toBeUndefined()
      expect(tsconfigs.shared.h3).toBeUndefined()
    }
  })

  it.for([4, 5])('types `nitropack` and `nitropack/types` in the server program of a Nuxt %i app as Nitro\'s types with `nitroLegacy.specifiers`', async (major) => {
    for (const specifiers of [true, false]) {
      const tsconfigs = await withTsConfigs({ modules: [asNuxtMajor(major)], nitroLegacy: { specifiers } })
      for (const specifier of ['nitropack', 'nitropack/types']) {
        const declaration = expect(tsconfigs.server[specifier]?.[0])
        if (specifiers) {
          declaration.toMatch(/nitro-compat\/\w+\/runtime\/nitro-v2-types$/)
        } else {
          declaration.not.toMatch(/nitro-v2-types/)
        }
      }
      const firstReference = tsconfigs.serverDeclaration.split('\n')[0]
      if (specifiers) {
        expect(firstReference).toMatch(/^\/\/\/ <reference path=".*nitro-compat\/\w+\/runtime\/nitro-v2-types(?:\.d)?\.ts" \/>$/)
      } else {
        expect(tsconfigs.serverDeclaration).not.toContain('nitro-v2-types')
      }
      for (const specifier of ['nitropack/runtime', '#internal/nitro']) {
        expect(tsconfigs.server[specifier]?.[0]).not.toMatch(/nitro-v2-types/)
      }
    }
  })

  it('resolves the h3 v1 helpers of a Nuxt 4 app to the app h3 v1 shim', async () => {
    await withNitro({ modules: [asNuxtMajor(4)], nitroLegacy: { h3: false } }, async (_nitro, nitroConfig, nuxt) => {
      const plugin = findH3RuntimePlugin(nitroConfig)
      const entry = resolveModulePath('@nuxt/nitro-server/h3', { from: directoryToURL(nuxt.options.appDir) })
      expect(nitroConfig.alias!['@nuxt/nitro-server/h3']).toMatch(/nitro-compat\/\w+\/runtime\/h3-v1-app\.[mt]s$/)
      expect(await plugin!.resolveId.handler(entry)).toMatch(/nitro-compat\/\w+\/runtime\/h3-v1-app\.[mt]s$/)
      expect(await plugin!.resolveId.handler('h3')).toBeUndefined()
      expect(await plugin!.resolveId.handler(h3Entry('1'))).toBeUndefined()

      const vitePlugin = await findViteH3RuntimePlugin(nuxt)
      expect(vitePlugin!.applyToEnvironment({ name: 'ssr' })).toBe(true)
      expect(vitePlugin!.applyToEnvironment({ name: 'client' })).toBe(false)
      expect(vitePlugin!.resolveId('@nuxt/nitro-server/h3')).toMatch(/nitro-compat\/\w+\/runtime\/h3-v1-app\.[mt]s$/)
      expect(vitePlugin!.resolveId('h3', join(nuxt.options.srcDir, 'components/Test.vue'))).toBeUndefined()
    })
  })

  it('resolves `h3` in the server build of a Nuxt 4 app to the app h3 v1 shim with `nitroLegacy.h3`', async () => {
    await withNitro({ modules: [asNuxtMajor(4)], nitroLegacy: { h3: true } }, async (_nitro, nitroConfig, nuxt) => {
      const appShim = /nitro-compat\/\w+\/runtime\/h3-v1-app\.[mt]s$/
      const vitePlugin = await findViteH3RuntimePlugin(nuxt)
      expect(vitePlugin!.applyToEnvironment({ name: 'client' })).toBe(false)
      expect(vitePlugin!.resolveId('h3', join(nuxt.options.srcDir, 'components/Test.vue'))).toMatch(appShim)
      expect(vitePlugin!.resolveId('h3', '/project/node_modules/some-module/dist/runtime/components/Test.vue')).toMatch(appShim)
      expect(vitePlugin!.resolveId('h3', '/project/node_modules/nitro/lib/h3.mjs')).toBeUndefined()
      expect(vitePlugin!.resolveId('h3', '/project/node_modules/.pnpm/h3@2.0.0/node_modules/h3/dist/index.mjs')).toBeUndefined()
      expect(vitePlugin!.resolveId('h3/rules', join(nuxt.options.srcDir, 'components/Test.vue'))).toBeUndefined()

      const plugin = findH3RuntimePlugin(nitroConfig)
      expect(nitroConfig.alias!.h3).toBeUndefined()
      expect(await plugin!.resolveId.handler('h3')).toBeUndefined()
      expect(await plugin!.resolveId.handler(h3Entry('1'))).toMatch(appShim)
      expect(await plugin!.resolveId.handler(h3Entry('2'))).toMatch(appShim)
      expect(await plugin!.resolveId.handler(resolveModulePath('h3/rules', { from: import.meta.url }))).toBeUndefined()
    })
  })

  it('leaves the h3 helpers of a Nuxt 5 app unaliased', async () => {
    await withNitro({ modules: [asNuxtMajor(5)], nitroLegacy: true }, async (_nitro, nitroConfig, nuxt) => {
      expect(nitroConfig.alias!['@nuxt/nitro-server/h3']).toBeUndefined()
      expect(findH3RuntimePlugin(nitroConfig)).toBeUndefined()
      expect(await findViteH3RuntimePlugin(nuxt)).toBeUndefined()
    })
  })

  it('keys cached responses on their query for a Nuxt 4 app with the nitro v2 config layer', async () => {
    await withNitro({ modules: [asNuxtMajor(4)], nitroLegacy: true }, (_nitro, nitroConfig) => {
      expect(nitroConfig.cache?.defaults?.allowQuery).toBe(true)
    })
    await withNitro({ modules: [asNuxtMajor(4)], nitroLegacy: { config: false } }, (_nitro, nitroConfig) => {
      expect(nitroConfig.cache?.defaults?.allowQuery).toBeUndefined()
    })
    await withNitro({ modules: [asNuxtMajor(4)], nitroLegacy: true, nitro: { cache: { defaults: { allowQuery: ['page'] } } } }, (_nitro, nitroConfig) => {
      expect(nitroConfig.cache?.defaults?.allowQuery).toEqual(['page'])
    })
    await withNitro({ modules: [asNuxtMajor(5)], nitroLegacy: true }, (_nitro, nitroConfig) => {
      expect(nitroConfig.cache?.defaults?.allowQuery).toBeUndefined()
    })
  }, 60_000)

  it.for(['vite', 'webpack'] as const)('registers server import protection once, ahead of other resolvers, with the %s builder', async (builder) => {
    await withNitro({ builder }, (_nitro, nitroConfig, nuxt) => {
      const isImpound = (plugin: unknown) => (plugin as { name?: string } | null)?.name === 'impound'
      const plugins = [nitroConfig.rollupConfig!.plugins].flat().filter(isImpound) as Array<{ resolveId?: { order?: string } }>
      expect(plugins).toHaveLength(1)
      expect(plugins[0]!.resolveId?.order).toBe('pre')
      expect(nuxt.options.vite.plugins?.flat().filter(isImpound) ?? []).toHaveLength(0)
    })
  })

  it('lets dev error reports read the server bundle the vite dev server denies', async () => {
    const buildDir = await mkdtemp(join(tmpdir(), 'nuxt-[dev](x)$a,b@-'))
    onTestFinished(() => rm(buildDir, { recursive: true, force: true }))
    await withNitro({ dev: true, buildDir }, async (nitro, _nitroConfig, nuxt) => {
      const nuxtOutputPattern = `${resolve(nitro.options.output.serverDir).replace(/[\\*?[\]{}()!+@|]/g, '\\$&')}/**`
      const nitroOutputPattern = `${resolve(nitro.options.output.serverDir).replace(/[*?[\]{}()!+@|"'^$,\\]/g, '\\$&')}/**`
      const fs = { allow: [nuxt.options.rootDir], deny: ['.env', '**/app-secret', nuxtOutputPattern, nitroOutputPattern], strict: true }
      const viteServer = { config: { server: { fs, allowedHosts: [] } }, middlewares: { use: () => {} } }
      // eslint-disable-next-line @typescript-eslint/no-deprecated
      await nuxt.callHook('vite:serverCreated', viteServer as any, { isClient: true, isServer: true })

      const options = await (nitro.options.virtual['#internal/dev-server-logs-options'] as () => string)()
      const reportFs = JSON.parse(/^export const reportFs = (.+);$/m.exec(options)![1]!)
      expect(reportFs).toEqual({ ...fs, deny: ['.env', '**/app-secret'] })
    })
  }, 60_000)

  it('disables nitro built-in devtools json unless explicitly configured', async () => {
    await withNitro({}, (nitro) => {
      expect(nitro.options.devServer.devtoolsJson).toBe(false)
    })
    await withNitro({ nitro: { devServer: { devtoolsJson: true } } }, (nitro) => {
      expect(nitro.options.devServer.devtoolsJson).toBe(true)
    })
  }, 60_000)

  it.each([
    [{ dev: false, logLevel: 'info' }, 1],
    [{ dev: false, logLevel: 'verbose' }, 1],
    [{ dev: false, logLevel: 'silent' }, 0],
    [{ dev: false, logLevel: 'info', nitro: { logLevel: 3 } }, 3],
    [{ dev: true, logLevel: 'info' }, 3],
  ] satisfies Array<[NuxtConfig, number]>)('only prints warnings and errors from nitro in a production build unless the project sets a level (%j)', async (overrides, logLevel) => {
    await withNitro(overrides, (nitro) => {
      expect(nitro.options.logLevel).toBe(logLevel)
    })
  }, 60_000)

  it('lets the previous dev worker finish its requests for up to 10s on reload', async () => {
    await withNitro({}, (nitro) => {
      expect(nitro.options.devServer.drain).toEqual({ timeout: 10_000 })
    })
    await withNitro({ nitro: { devServer: { drain: false } } }, (nitro) => {
      expect(nitro.options.devServer.drain).toBe(false)
    })
  })

  it.each<[name: string, overrides: NuxtConfig, routes: string[], indexRoutes: string[]]>([
    ['root enabled', { prerender: { ignore: ['/about'] } }, ['/'], ['/']],
    ['both index routes configured', {}, ['/', '/index.html'], ['/']],
    ['root not scheduled', {}, ['/about'], ['/index.html']],
    ['root ignored', { prerender: { ignore: [/^\/$/] } }, ['/'], ['/', '/index.html']],
    ['root ignored by prefix', { prerender: { ignore: ['/'] } }, ['/'], ['/', '/index.html']],
    ['root ignored by function', { prerender: { ignore: [(path: string) => path === '/'] } }, ['/'], ['/', '/index.html']],
    ['root ignored by route pattern', { prerender: { ignore: ['/:page(\\d+)?'] } }, ['/'], ['/', '/index.html']],
    ['root disabled by route rule', { routeRules: { '/': { prerender: false } } }, ['/'], ['/', '/index.html']],
    ['root re-enabled by a more specific route rule', { routeRules: { '/**': { prerender: false }, '/': { prerender: true } } }, ['/'], ['/']],
  ])('schedules the index.html fallback of a client-only app when %s', async (_name, overrides, routes, indexRoutes) => {
    await withNitro({ ...overrides, dev: false, ssr: false, nitro: { ...overrides.nitro, static: true } }, async (nitro) => {
      const scheduled = new Set(routes)
      await nitro.hooks.callHook('prerender:routes', scheduled)
      expect([...scheduled].filter(route => route === '/' || route === '/index.html')).toEqual(indexRoutes)
    })
  }, 60_000)

  it('describes the deploy command of the preset, to run from the project root', async () => {
    await withNitro({ dev: false, nitro: { commands: { deploy: 'npx wrangler --cwd ./ pages deploy' }, output: { dir: 'my output' } } }, (_nitro, _nitroConfig, nuxt) => {
      expect(nuxt.serverBuild.deploy?.command?.()).toBe('npx wrangler --cwd "my output/" pages deploy')
    })
    await withNitro({ dev: false }, (_nitro, _nitroConfig, nuxt) => {
      expect(nuxt.serverBuild.deploy?.command?.()).toBeUndefined()
    })
  }, 60_000)
})

describe('nitro config from nuxt options', () => {
  it('passes the rules a module reads and replaces through `nitro.routeRules` to Nitro', async () => {
    const seen: string[] = []
    const securityModule = (_options: unknown, nuxt: Nuxt) => {
      const nitroOptions = nuxt.options.nitro as NitroConfig & { routeRules: Record<string, any> }
      nitroOptions.routeRules = defu({ '/**': { headers: { 'x-frame-options': 'DENY' } } }, nitroOptions.routeRules)
      for (const route in nitroOptions.routeRules) {
        seen.push(route)
        const rule = nitroOptions.routeRules[route]
        if (rule?.security) {
          nitroOptions.routeRules[route] = defu({ headers: rule.security.headers }, rule)
        }
      }
    }
    await withNitro({
      modules: [securityModule],
      routeRules: { '/**': { cors: true }, '/api/**': { security: { headers: { 'x-api': '1' } } } as never },
    }, (_nitro, nitroConfig, nuxt) => {
      expect(seen).toEqual(['/**', '/api/**'])
      expect(nitroConfig.routeRules!['/**']).toMatchObject({ cors: true, headers: { 'x-frame-options': 'DENY' } })
      expect(nitroConfig.routeRules!['/api/**']).toMatchObject({ headers: { 'x-api': '1' } })
      expect((nuxt.options.nitro as NitroConfig).routeRules).toBe(nuxt.options.routeRules)
    })
  })

  it('passes the routes a module adds and filters through `nitro.prerender.routes` to Nitro', async () => {
    const sitemapModule = (_options: unknown, nuxt: Nuxt) => {
      const nitroOptions = nuxt.options.nitro as NitroConfig & { prerender: { routes?: string[] } }
      nitroOptions.prerender ||= {}
      nitroOptions.prerender.routes ||= []
      nitroOptions.prerender.routes.push('/sitemap.xml', '/__sitemap__/debug.json')
      nitroOptions.prerender.routes = nitroOptions.prerender.routes.filter(route => route !== '/__sitemap__/debug.json')
    }
    await withNitro({ modules: [sitemapModule], prerender: { routes: ['/a'] } }, (nitro, _nitroConfig, nuxt) => {
      expect(nitro.options.prerender.routes).toEqual(expect.arrayContaining(['/a', '/sitemap.xml']))
      expect(nitro.options.prerender.routes).not.toContain('/__sitemap__/debug.json')
      expect(nuxt.options.prerender.routes).toEqual(['/a', '/sitemap.xml'])
    })
  })

  it('folds `nitro.routeRules` and `nitro.prerender` into the top-level options', async () => {
    await withDiagnosticsAsync(() => withNitro({
      routeRules: { '/a': { ssr: false }, '/c': { swr: 60 } },
      prerender: { routes: ['/a'], crawlLinks: true },
      nitro: { routeRules: { '/b': { prerender: true }, '/c': { cache: false } }, prerender: { routes: ['/b', '/a'] } } as NuxtConfig['nitro'],
    }, (nitro, nitroConfig, nuxt) => {
      expect(nuxt.options.routeRules).toEqual({ '/a': { ssr: false }, '/b': { prerender: true }, '/c': { cache: false } })
      expect(nuxt.options.prerender).toEqual({ routes: ['/a', '/b'], crawlLinks: true })
      expect(nitro.options.prerender.routes).toEqual(['/a', '/b'])
      expect(nitroConfig.routeRules!['/c']).toEqual({ cache: false })
      expect(nitroConfig.prerender).toMatchObject({ routes: ['/a', '/b'], crawlLinks: true })
    }), 'NUXT_B5042')
  })

  it('derives the runtime config Nitro receives after the `nitro:config` hook', async () => {
    const runtimeConfigModule = (_options: unknown, nuxt: Nuxt) => {
      ;((nuxt.options.nitro as NitroConfig).runtimeConfig as Record<string, unknown>).early = 'a'
      nuxt.hook('nitro:config', () => {
        nuxt.options.runtimeConfig.late = 'b'
      })
    }
    await withNitro({
      modules: [runtimeConfigModule],
      app: { baseURL: './sub/' },
      runtimeConfig: { public: { fromNuxt: true } },
      nitro: { runtimeConfig: { public: { fromNitro: true } } as never },
    }, (nitro, _nitroConfig, nuxt) => {
      expect(nitro.options.runtimeConfig).toMatchObject({
        early: 'a',
        late: 'b',
        public: { fromNuxt: true, fromNitro: true },
        app: { baseURL: '/sub/' },
      })
      expect(nitro.options.runtimeConfig.nitro).not.toHaveProperty('envPrefix')
      expect(nuxt.options.runtimeConfig.app.baseURL).toBe('./sub/')
      expect(nuxt.options.runtimeConfig).not.toHaveProperty('nitro')
      expect((nuxt.options.nitro as NitroConfig).runtimeConfig).toBe(nuxt.options.runtimeConfig)
    })
  })

  it('preserves `null` runtime config defaults without letting Nitro mutate `nuxt.options.runtimeConfig`', async () => {
    await withNitro({
      runtimeConfig: {
        nullable: z.number().nullable().default(null),
        ports: z.array(z.object({ port: z.number().nullable() })).default([{ port: null }]),
        plainNull: null,
        nested: { value: null, tags: ['a'] },
      } as NuxtConfig['runtimeConfig'],
    }, async (nitro, _nitroConfig, nuxt) => {
      expect(nuxt.options.runtimeConfig).toMatchObject({
        nullable: null,
        plainNull: null,
        nested: { value: null, tags: ['a'] },
      })

      const { default: schema, runtimeConfig } = await loadSchemaModule(nitro)
      expect(runtimeConfig).toMatchObject({
        nullable: null,
        ports: [{ port: null }],
        plainNull: null,
        nested: { value: null, tags: ['a'] },
      })
      expect(schema.p.nullable).toEqual({ o: ['n', 'z'] })
      expect(schema.p.plainNull).toEqual({ o: ['z', 's'] })
      expect(schema.p.nested).toEqual({ p: { value: { o: ['z', 's'] }, tags: { a: 's' } } })
    })
  })

  it.each([
    ['replaces the runtime config in `nitro:config`', {
      'nitro:config' (config: NitroConfig) {
        const { secret: _secret, ...rest } = config.runtimeConfig!
        config.runtimeConfig = { ...rest, public: {} }
      },
    }],
    ['deletes from the runtime config in `nitro:init`', {
      'nitro:init' (nitro: Nitro) {
        delete nitro.options.runtimeConfig.secret
        delete (nitro.options.runtimeConfig.public as Record<string, unknown>).hidden
      },
    }],
  ])('leaves out keys when a module %s', async (_label, hooks) => {
    await withNitro({
      modules: [(_options: unknown, nuxt: Nuxt) => { nuxt.hooks.addHooks(hooks as never) }],
      runtimeConfig: { secret: 'secret', plainNull: null, public: { hidden: 'hidden' } } as NuxtConfig['runtimeConfig'],
    }, async (nitro) => {
      const { default: schema, runtimeConfig } = await loadSchemaModule(nitro)
      expect(runtimeConfig).not.toHaveProperty('secret')
      expect(runtimeConfig.public).toEqual({})
      expect(runtimeConfig.plainNull).toBeNull()
      expect(schema.p).not.toHaveProperty('secret')
    })
  })

  it('keeps `null` runtime config defaults when a reload fails', async () => {
    let fail = true
    const failOnce = () => {
      if (fail) {
        fail = false
        throw new Error('reload failed')
      }
    }
    await withNitro({
      nitro: { hooks: { 'build:reload': failOnce } } as never,
      runtimeConfig: { nullable: null } as unknown as NuxtConfig['runtimeConfig'],
    }, async (nitro) => {
      await expect(nitro.updateConfig({})).rejects.toThrow('reload failed')
      expect(nitro.options.runtimeConfig).toHaveProperty('nullable', null)

      await nitro.updateConfig({})
      expect(nitro.options.runtimeConfig).toHaveProperty('nullable', null)
    })
  }, 60_000)

  it('keeps what modules set for the prerenderer in place of a `null` runtime config default', async () => {
    const customise = (_options: unknown, nuxt: Nuxt) => {
      nuxt.hook('nitro:init', (nitro) => {
        nitro.hooks.hook('prerender:config', async (config) => {
          await Promise.resolve()
          const { removed: _removed, ...runtimeConfig } = config.runtimeConfig as Record<string, any>
          config.runtimeConfig = { ...runtimeConfig, empty: '', nested: { ...runtimeConfig.nested, empty: '' } } as never
        })
      })
    }
    await withNitro({
      modules: [customise],
      runtimeConfig: { empty: null, kept: null, removed: null, nested: { empty: null, kept: null } } as unknown as NuxtConfig['runtimeConfig'],
    }, async (nitro) => {
      const config = { ...nitro.options._config, rootDir: nitro.options.rootDir, preset: 'nitro-prerender' }
      await nitro.hooks.callHook('prerender:config', config)
      const prerenderer = await createNitro(config)
      try {
        await nitro.hooks.callHook('prerender:init', prerenderer)
        const { runtimeConfig } = await loadSchemaModule(prerenderer)
        expect(runtimeConfig).toMatchObject({ empty: '', kept: null, nested: { empty: '', kept: null } })
        expect(runtimeConfig).not.toHaveProperty('removed')
      } finally {
        await prerenderer.close()
      }
    })
  }, 60_000)

  it('keeps what modules set in place of a `null` runtime config default', async () => {
    const setValues = (_options: unknown, nuxt: Nuxt) => {
      nuxt.hook('nitro:init', (nitro) => {
        const runtimeConfig = nitro.options.runtimeConfig as Record<string, any>
        runtimeConfig.empty = ''
        runtimeConfig.list = ['']
        delete runtimeConfig.public.removed
      })
    }
    await withNitro({
      modules: [setValues],
      runtimeConfig: { empty: null, list: [null], kept: null, ports: [{ port: null }], public: { removed: null } } as unknown as NuxtConfig['runtimeConfig'],
    }, async (nitro, _nitroConfig, nuxt) => {
      const expected = { empty: '', list: [''], kept: null, ports: [{ port: null }], public: {} }
      const served = async () => {
        const { runtimeConfig } = await loadSchemaModule(nitro)
        const { empty, list, kept, ports, public: publicConfig } = runtimeConfig
        return { empty, list, kept, ports, public: publicConfig }
      }
      expect(await served()).toEqual(expected)

      await nitro.updateConfig({ runtimeConfig: { ...nitro.options.runtimeConfig, updated: null } as never })
      expect(await served()).toEqual(expected)
      expect(nitro.options.runtimeConfig).toHaveProperty('updated', null)

      await nuxt.runWithContext(() => updateRuntimeConfig({ kept: 'set' }))
      expect(await served()).toEqual({ ...expected, kept: 'set' })
    })
  }, 60_000)

  it('merges `nitro.tracingChannel` over `tracingChannel`', async () => {
    await withNitro({
      tracingChannel: { h3: false },
      nitro: { tracingChannel: { srvx: false } } as NuxtConfig['nitro'],
    }, (_nitro, nitroConfig, nuxt) => {
      expect(nitroConfig.tracingChannel).toEqual({ nuxt: true, srvx: false, h3: false, unstorage: true })
      expect(nuxt.options.tracingChannel).toEqual({ nuxt: true, srvx: true, h3: false, unstorage: true })
    })
    await withNitro({ nitro: { tracingChannel: true } as NuxtConfig['nitro'] }, (_nitro, nitroConfig, nuxt) => {
      expect(nitroConfig.tracingChannel).toEqual({})
      expect(nuxt.options.tracingChannel).toBe(false)
    })
    await withNitro({ tracingChannel: true, nitro: { tracingChannel: false } as NuxtConfig['nitro'] }, (_nitro, nitroConfig, nuxt) => {
      expect(nitroConfig.tracingChannel).toBe(false)
      expect(nuxt.options.tracingChannel).toEqual({ nuxt: true, srvx: true, h3: true, unstorage: true })
    })
  })

  it('passes on a runtime config already resolved for Nitro', () => {
    const runtimeConfig = { appSecret: '', app: { baseURL: '/', buildAssetsDir: '/_nuxt/', cdnURL: '', buildId: 'a' }, public: {} } as NitroConfig['runtimeConfig']
    expect(resolveNitroRuntimeConfig(runtimeConfig)).toBe(runtimeConfig)
    const relative = { ...runtimeConfig!, app: { ...runtimeConfig!.app, baseURL: './' } } as NitroConfig['runtimeConfig']
    const resolved = resolveNitroRuntimeConfig(relative)
    expect(resolved).toMatchObject({ app: { baseURL: '/' } })
    expect(resolveNitroRuntimeConfig(resolved)).toBe(resolved)
  })

  it('drops ignore patterns outside `serverDir`', async () => {
    await withNitro({ ignore: ['/vendor', '!/vendor', '/server/ignored.ts', '!/server/kept.ts', '/**/secret.ts', '/'] }, (_nitro, nitroConfig) => {
      expect(nitroConfig.ignore?.filter(p => /^!?\.\.(?:$|\/)/.test(p))).toStrictEqual([])
      expect(nitroConfig.ignore).not.toContain('../vendor')
      expect(nitroConfig.ignore).not.toContain('!../vendor')
      expect(nitroConfig.ignore).not.toContain('../.nuxt')
      expect(nitroConfig.ignore).toContain('ignored.ts')
      expect(nitroConfig.ignore).toContain('!kept.ts')
      expect(nitroConfig.ignore).toContain('**/secret.ts')
      expect(nitroConfig.ignore).toContain('**/*.spec.ts')
    })
  })

  it('activates the island renderer under `auto` for nested server pages', async () => {
    await withNitro({ dev: false, experimental: { componentIslands: 'auto' } }, (nitro, _nitroConfig, nuxt) => {
      const renderVirtual = nitro.options.virtual['#internal/nuxt/island-renderer.mjs'] as () => string
      nuxt.apps.default = {
        components: [],
        pages: [{
          name: 'parent',
          file: '/app/pages/parent.vue',
          path: '/parent',
          children: [{
            name: 'parent-child',
            file: '/app/pages/parent/child.vue',
            path: 'child',
          }],
        }],
      } as unknown as NonNullable<Nuxt['apps']['default']>

      expect(renderVirtual()).toContain('export default { fetch: () => undefined }')

      nuxt.apps.default.pages![0]!.children![0]!.mode = 'server'
      expect(renderVirtual()).toContain('export { default, renderIslandInProcess } from ')
    })
  })

  it.each([
    ['no relevant rules', {}, true],
    ['unrelated rules', { '/other/**': { headers: { 'x-test': 'other' } } }, true],
    ['all islands', { '/__nuxt_island/**': { headers: { 'x-test': 'island' } } }, false],
    ['one island URL', { '/__nuxt_island/Foo_abc.json': { headers: { 'x-test': 'specific' } } }, false],
    ['a redirect on one percent-encoded island URL', { '/%5F%5Fnuxt_island/Foo_abc.json': { redirect: '/elsewhere' } }, false],
    ['headers on one percent-encoded island URL', { '/%5F%5Fnuxt_island/Foo_abc.json': { headers: { 'x-test': 'specific' } } }, false],
    ['custom module rule on islands', { '/__nuxt_island/**': { auth: true } as any }, false],
  ] as const)('sets `islandInProcess` appropriately with %s', async (_name, routeRules, enabled) => {
    await withNitro({ experimental: { componentIslands: true }, routeRules }, async (_nitro, config) => {
      const generate = config.virtual!['nuxt/internal/renderer-config'] as () => Promise<string>
      expect(await generate()).toContain(`export const islandInProcess = ${enabled}`)
    })
  })

  it('sets `islandInProcess` to false with a rule on an island URL that starts with the base URL', async () => {
    await withNitro({ app: { baseURL: '/__nuxt_island/' }, experimental: { componentIslands: true }, routeRules: { '/__nuxt_island/Foo_abc.json': { redirect: '/elsewhere' } } }, async (_nitro, config) => {
      const generate = config.virtual!['nuxt/internal/renderer-config'] as () => Promise<string>
      expect(await generate()).toContain('export const islandInProcess = false')
    })
  })

  it.each([
    ['island middleware', [{ route: '/__nuxt_island/**', middleware: true }]],
    ['wildcard root middleware', [{ route: '/*', middleware: true }]],
    ['parameterized middleware', [{ route: '/:scope/**', middleware: true }]],
    ['custom non-middleware island route handler', [{ route: '/__nuxt_island/**', middleware: false }]],
  ] as const)('disables in-process islands when %s is registered', async (_name, entries) => {
    const dir = await mkdtemp(join(tmpdir(), 'island-middleware-'))
    onTestFinished(() => rm(dir, { recursive: true, force: true }))
    const handler = join(dir, 'handler.ts')
    writeFileSync(handler, 'export default () => undefined')
    await withNitro({
      experimental: { componentIslands: true },
      serverHandlers: entries.map(e => ({ ...e, handler })),
    }, async (_nitro, config) => {
      const generate = config.virtual!['nuxt/internal/renderer-config'] as () => Promise<string>
      expect(await generate()).toContain('export const islandInProcess = false')
    })
  })

  it('disables in-process islands when a user Nitro server plugin is registered', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'island-plugin-'))
    onTestFinished(() => rm(dir, { recursive: true, force: true }))
    const plugin = join(dir, 'auth.ts')
    writeFileSync(plugin, 'export default () => {}')
    await withNitro({
      experimental: { componentIslands: true },
      nitro: { plugins: [plugin] },
    }, async (_nitro, config) => {
      const generate = config.virtual!['nuxt/internal/renderer-config'] as () => Promise<string>
      expect(await generate()).toContain('export const islandInProcess = false')
    })
  })

  it('keeps in-process islands with the server plugins of the Nitro v2 compatibility layer', async () => {
    await withNitro({
      experimental: { componentIslands: true },
      nitroLegacy: true,
    }, async (nitro, config) => {
      expect(nitro.options.plugins.some(plugin => plugin.includes('nitro-compat'))).toBe(true)
      const generate = config.virtual!['nuxt/internal/renderer-config'] as () => Promise<string>
      expect(await generate()).toContain('export const islandInProcess = true')
    })
  })
})
