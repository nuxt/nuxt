import process from 'node:process'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { normalize } from 'pathe'
import type { NitroConfig, NuxtConfig, NuxtOptions } from '@nuxt/schema'

import { resolveNuxtOptions } from '../../src/config/index.ts'

vi.mock('node:fs', async importOriginal => ({
  ...await importOriginal<typeof import('node:fs')>(),
  existsSync: (id: string) => id.endsWith('app'),
}))

const resolveConfig = resolveNuxtOptions

function withWarnings<T> (fn: () => T) {
  const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
  try {
    const result = fn()
    return { result, warnings: warn.mock.calls.map(call => String(call[0])).join('\n') }
  } finally {
    warn.mockRestore()
  }
}

describe('folder structure', () => {
  const stripRoot = (dir: string) => normalize(dir).replace(normalize(process.cwd()), '<cwd>')

  it.each<[NuxtConfig, Record<string, string>]>([
    [{}, { rootDir: '<cwd>', srcDir: '<cwd>/app', serverDir: '<cwd>/server', app: '<cwd>/app', modules: '<cwd>/modules', public: '<cwd>/public' }],
    [{ srcDir: 'src/', rootDir: '/test' }, { rootDir: '/test', srcDir: '/test/src', serverDir: '/test/server', app: '/test/src', modules: '/test/modules', public: '/test/public' }],
    [{ serverDir: '/myServer' }, { rootDir: '<cwd>', srcDir: '<cwd>/app', serverDir: '/myServer', app: '<cwd>/app', modules: '<cwd>/modules', public: '<cwd>/public' }],
  ])('resolves directories for %j', (config, expected) => {
    const options = resolveConfig(config)
    expect({
      rootDir: stripRoot(options.rootDir),
      srcDir: stripRoot(options.srcDir),
      serverDir: stripRoot(options.serverDir),
      app: stripRoot(options.dir.app),
      modules: stripRoot(options.dir.modules),
      public: stripRoot(options.dir.public),
    }).toEqual(expected)
    expect(stripRoot(options.workspaceDir!)).toBe(expected.rootDir)
  })
})

describe('future.compatibilityVersion', () => {
  it('resolves to 5 without complaining when unset or set to 5', () => {
    for (const future of [{}, { compatibilityVersion: 5 as const }]) {
      const { result, warnings } = withWarnings(() => resolveConfig({ future }))
      expect(result.future.compatibilityVersion).toBe(5)
      expect(warnings).not.toContain('NUXT_B5029')
    }
  })

  it.each([4, 3, 6, '4'])('is forced to 5 when set to %j, and says so', (compatibilityVersion) => {
    const { result, warnings } = withWarnings(() => resolveConfig({ future: { compatibilityVersion: compatibilityVersion as 5 } }))
    expect(result.future.compatibilityVersion).toBe(5)
    expect(warnings).toContain('NUXT_B5029')
  })

  it('does not revert other defaults when set to 4', () => {
    const { result } = withWarnings(() => resolveConfig({ future: { compatibilityVersion: 4 } }))
    expect(result.router.options.sensitive).toBe(true)
    expect(result.experimental.typedPages).toBe(true)
    expect(result.vue.optionsApi).toBe(false)
  })
})

describe('future.typescriptBundlerResolution', () => {
  it.each<[NuxtConfig, boolean, string | false]>([
    [{}, true, false],
    [{ future: { typescriptBundlerResolution: true } }, true, false],
    [{ future: { typescriptBundlerResolution: false } }, false, 'future.typescriptBundlerResolution'],
    [{ experimental: { typescriptBundlerResolution: false } as NuxtConfig['experimental'] }, false, 'experimental.typescriptBundlerResolution'],
  ])('resolves `typescriptBundlerResolution` from %j to %j, warning about: %j', (config, expected, warnedOption) => {
    const { result, warnings } = withWarnings(() => resolveConfig(config))
    // eslint-disable-next-line @typescript-eslint/no-deprecated
    expect(result.future.typescriptBundlerResolution).toBe(expected)
    expect(warnings.includes('NUXT_B5050')).toBe(warnedOption !== false)
    expect(/`(\S+): false` is deprecated/.exec(warnings)?.[1] ?? false).toBe(warnedOption)
  })
})

describe('experimental', () => {
  it('defaults `watcher` to `builder` and respects an explicit value', () => {
    expect((resolveConfig({ srcDir: '/test', rootDir: '/test' })).experimental.watcher).toBe('builder')
    expect((resolveConfig({ experimental: { watcher: 'parcel' } })).experimental.watcher).toBe('parcel')
  })

  it.each([
    [{}, true, true],
    [{ early404: false }, true, false],
    [{ staticRoutes: false }, false, false],
    [{ staticRoutes: false, early404: true }, false, true],
  ])('resolves `staticRoutes` and `early404` from %j', (experimental, staticRoutes, early404) => {
    const result = resolveConfig({ experimental })
    expect(result.experimental.staticRoutes).toBe(staticRoutes)
    expect(result.experimental.early404).toBe(early404)
  })

  it('keeps client and server error status codes in `prerenderErrorPages`', () => {
    expect((resolveConfig({ experimental: { prerenderErrorPages: [404, 500] } })).experimental.prerenderErrorPages).toEqual([404, 500])
  })

  it('drops status codes that cannot be error pages from `prerenderErrorPages`, and says so', () => {
    const { result, warnings } = withWarnings(() => resolveConfig({ experimental: { prerenderErrorPages: [200, 404.5, 404] } }))
    expect(result.experimental.prerenderErrorPages).toEqual([404])
    expect(warnings).toContain('NUXT_B5020')
  })

  it.each([
    [{}, false, false],
    [{ experimental: { asyncContext: true } }, true, true],
    [{ experimental: { asyncContext: false } }, false, true],
    [{ features: { asyncContext: true } }, true, false],
    [{ features: { asyncContext: false }, experimental: { asyncContext: true } }, false, true],
  ])('resolves `features.asyncContext` from %j to %j, warning: %j', (config, asyncContext, warns) => {
    const { result, warnings } = withWarnings(() => resolveConfig(config as NuxtConfig))
    expect(result.features.asyncContext).toBe(asyncContext)
    expect('asyncContext' in result.experimental).toBe(false)
    expect(warnings.includes('NUXT_B5051')).toBe(warns)
  })

  it('validates `experimental.asyncContext` only when `features.asyncContext` is not a boolean', () => {
    const overridden = withWarnings(() => resolveConfig({
      features: { asyncContext: true },
      experimental: { asyncContext: 'yes' as never },
    }))
    expect(overridden.result.features.asyncContext).toBe(true)
    expect(overridden.warnings).toContain('NUXT_B5051')
    expect(overridden.warnings).not.toContain('NUXT_B5041')

    const fallback = withWarnings(() => resolveConfig({
      experimental: { asyncContext: 'yes' as never },
    }))
    expect(fallback.result.features.asyncContext).toBe(false)
    expect(fallback.warnings).toContain('NUXT_B5051')
    expect(fallback.warnings).toContain('NUXT_B5041')
  })

  it.each([
    [undefined, 'automatic'],
    [true, 'manual'],
    [false, false],
    ['manual', 'manual'],
    ['automatic-immediate', 'automatic-immediate'],
    ['reload', 'automatic'],
  ])('resolves `emitRouteChunkError: %j` to %j', (emitRouteChunkError, expected) => {
    expect(resolveConfig({ experimental: { emitRouteChunkError: emitRouteChunkError as never } }).experimental.emitRouteChunkError).toBe(expected)
  })
})

describe('invalid values', () => {
  it.each<[NuxtConfig, (options: NuxtOptions) => unknown, unknown, string]>([
    [{ ssr: 'yes' as never }, options => options.ssr, true, '`ssr` was set to `"yes"`, but it has to be a boolean'],
    [{ appId: 123 as never }, options => options.appId, 'nuxt-app', '`appId` was set to `123`, but it has to be a string'],
    [{ dir: { pages: ['pages'] as never } }, options => options.dir.pages, 'pages', '`dir.pages` was set to an array, but it has to be a string'],
    [{ router: 'hash' as never }, options => options.router.options.hashMode, false, '`router` was set to `"hash"`, but it has to be an object'],
    [{ experimental: { watcher: 'fsevents' as never } }, options => options.experimental.watcher, 'builder', '`experimental.watcher` was set to `"fsevents"`, but it has to be one of'],
    [{ nitroLegacy: 'yes' as never }, options => options.nitroLegacy.h3, false, '`nitroLegacy` was set to `"yes"`, but it has to be a boolean or an object'],
    [{ nitroLegacy: { h3: 'off' as never } }, options => options.nitroLegacy.h3, true, '`nitroLegacy.h3` was set to `"off"`, but it has to be a boolean'],
    [{ imports: { autoImport: 'yes' as never } }, options => options.imports.autoImport, true, '`imports.autoImport` was set to `"yes"`, but it has to be a boolean'],
    [{ imports: { dirs: 'utils' as never } }, options => options.imports.dirs, [], '`imports.dirs` was set to `"utils"`, but it has to be an array'],
    [{ pages: { enabled: 'yes' as never } }, options => options.pages.enabled, undefined, '`pages.enabled` was set to `"yes"`, but it has to be a boolean'],
    [{ pages: { pattern: 1 as never } }, options => options.pages.pattern, undefined, '`pages.pattern` was set to `1`, but it has to be a string or an array of strings'],
    [{ compiler: { scan: 0 as never } }, options => options.compiler.scan, true, '`compiler.scan` was set to `0`, but it has to be a boolean'],
  ])('replaces %j with the default and warns', (config, read, expected, warning) => {
    const { result, warnings } = withWarnings(() => resolveConfig(config))
    expect(read(result)).toEqual(expected)
    expect(warnings).toContain('NUXT_B5041')
    expect(warnings).toContain(warning)
  })

  it.each<[string, NuxtConfig]>([
    ['an empty config', {}],
    ['keys set to undefined', { ssr: undefined, appId: undefined, router: undefined }],
    ['valid values', { ssr: false, appId: 'my-app', dir: { pages: 'routes' }, router: { options: { hashMode: true } } }],
  ])('does not warn about %s', (_, config) => {
    expect(withWarnings(() => resolveConfig(config)).warnings).not.toContain('NUXT_B5041')
  })
})

describe('runtimeConfig', () => {
  it('keeps `null` values and replaces `undefined` values with an empty string', () => {
    const { runtimeConfig } = resolveConfig({
      runtimeConfig: {
        val1: null,
        val2: undefined,
        val3: 0,
        val4: '',
        public: { nestedNull: null, nestedUndefined: undefined, nestedString: 'hello' },
      } as never,
    })
    expect(runtimeConfig).toMatchObject({
      val1: null,
      val2: '',
      val3: 0,
      val4: '',
      public: { nestedNull: null, nestedUndefined: '', nestedString: 'hello' },
    })
  })

  it('falls back to the `app` values for a `null` reserved app value', () => {
    const { runtimeConfig } = resolveConfig({
      app: { baseURL: '/custom-base/', buildAssetsDir: '/custom-assets/', cdnURL: 'https://cdn.example.com' },
      runtimeConfig: { app: { baseURL: null, buildAssetsDir: null, cdnURL: '' } } as never,
    })
    expect(runtimeConfig.app).toMatchObject({ baseURL: '/custom-base/', buildAssetsDir: '/custom-assets/', cdnURL: '' })
  })

  it('keeps `app` and `public` as objects when set to `null`', () => {
    const { runtimeConfig } = resolveConfig({
      app: { baseURL: '/fallback/' },
      buildId: 'fallback-build-id',
      runtimeConfig: { app: null, public: null } as never,
    })
    expect(runtimeConfig.app).toMatchObject({ baseURL: '/fallback/', buildId: 'fallback-build-id' })
    expect(runtimeConfig.public).toEqual({})
  })

  it('ignores `__proto__` while keeping `null` for `prototype` and `constructor`', () => {
    const { runtimeConfig } = resolveConfig({
      runtimeConfig: JSON.parse('{"__proto__":{"polluted":null},"custom":null,"prototype":null,"constructor":null}'),
    })
    expect(runtimeConfig).toMatchObject({ custom: null, prototype: null })
    expect(runtimeConfig.constructor).toBe(null)
    expect(Object.hasOwn(Object.prototype, 'polluted')).toBe(false)
  })
})

describe('nitro', () => {
  it('shares `routeRules`, `prerender` and `runtimeConfig` with the `nitro` namespace, folding in its values', () => {
    const { result: options, warnings } = withWarnings(() => resolveConfig({
      routeRules: { '/a': { ssr: false }, '/c': { swr: 60 } },
      prerender: { routes: ['/a'], crawlLinks: true },
      runtimeConfig: { secret: 'a', public: { fromNuxt: true } },
      nitro: {
        routeRules: { '/b': { prerender: true }, '/c': { cache: false } },
        prerender: { routes: ['/b'] },
        runtimeConfig: { public: { fromNitro: true } },
      } as unknown as NuxtConfig['nitro'],
    }))
    expect(options.routeRules).toEqual({ '/a': { ssr: false }, '/b': { prerender: true }, '/c': { cache: false } })
    expect(options.prerender).toEqual({ routes: ['/a', '/b'], crawlLinks: true })
    expect(options.runtimeConfig).toMatchObject({ secret: 'a', public: { fromNuxt: true, fromNitro: true } })
    expect(options.runtimeConfig).not.toHaveProperty('nitro')
    const nitro = options.nitro as NitroConfig
    expect(nitro.routeRules).toBe(options.routeRules)
    expect(nitro.prerender).toBe(options.prerender)
    expect(nitro.runtimeConfig).toBe(options.runtimeConfig)
    expect(warnings).toContain('NUXT_B5042')
  })

  it('gives an empty `nitro.runtimeConfig` value the same fallback as a top-level one', () => {
    const options = resolveConfig({
      runtimeConfig: { token: null, public: { key: undefined } } as never,
      nitro: { runtimeConfig: { other: null, public: { nitroKey: undefined, list: [null] } } } as unknown as NuxtConfig['nitro'],
    })
    expect(options.runtimeConfig).toMatchObject({ token: null, other: null, public: { key: '', nitroKey: '', list: [null] } })
  })

  it('overrides a top-level `runtimeConfig` value with a `null` from `nitro.runtimeConfig`', () => {
    const options = resolveConfig({
      runtimeConfig: { token: 'a', public: { key: 'b' } },
      nitro: { runtimeConfig: { token: null, public: null } } as unknown as NuxtConfig['nitro'],
    })
    expect(options.runtimeConfig).toMatchObject({ token: null, public: { key: 'b' } })
  })

  it.each([
    ['top-level', { experimental: { envExpansion: true } }],
    ['disabled', { experimental: { envExpansion: false } }],
    ['environment override', { $production: { experimental: { envExpansion: true } } }],
  ])('warns with `NUXT_B5055` when `nitro.experimental.envExpansion` is set (%s)', (_label, nitro) => {
    const { warnings } = withWarnings(() => resolveConfig({ nitro } as unknown as NuxtConfig))
    expect(warnings).toContain('NUXT_B5055')
  })

  it('does not warn with `NUXT_B5055` when `nitro.experimental.envExpansion` is unset', () => {
    const { warnings } = withWarnings(() => resolveConfig({ nitro: { experimental: {} } } as unknown as NuxtConfig))
    expect(warnings).not.toContain('NUXT_B5055')
  })

  it.each([
    ['runtimeConfig', { runtimeConfig: { nitro: { envPrefix: 'APP_' } } }],
    ['nitro.runtimeConfig', { nitro: { runtimeConfig: { nitro: { envPrefix: 'APP_' } } } }],
  ])('warns with `NUXT_B5056` when `%s` sets a custom `nitro.envPrefix`', (_label, config) => {
    const { warnings } = withWarnings(() => resolveConfig(config as unknown as NuxtConfig))
    expect(warnings).toContain('NUXT_B5056')
    expect(warnings).toContain('APP_')
  })

  it('does not warn with `NUXT_B5056` when `nitro.envPrefix` is `NUXT_`', () => {
    const { warnings } = withWarnings(() => resolveConfig({ runtimeConfig: { nitro: { envPrefix: 'NUXT_' } } } as unknown as NuxtConfig))
    expect(warnings).not.toContain('NUXT_B5056')
  })

  it('combines `prerender.routes` and `nitro.prerender.routes`, deduplicated', () => {
    const { result, warnings } = withWarnings(() => resolveConfig({
      prerender: { routes: ['/a', '/b'] },
      nitro: { prerender: { routes: ['/b', '/c'] } } as NuxtConfig['nitro'],
    }))
    expect(result.prerender.routes).toEqual(['/a', '/b', '/c'])
    expect(warnings.match(/NUXT_B5042/g)).toHaveLength(1)
    expect(warnings).toContain('`prerender.routes` is set in both `prerender` and `nitro.prerender`')
  })

  it('combines `prerender.ignore` by identity', () => {
    const pattern = /^\/a/
    const skip = (path: string) => path === '/b'
    const { result, warnings } = withWarnings(() => resolveConfig({
      prerender: { ignore: ['/x', pattern] },
      nitro: { prerender: { ignore: [pattern, skip] } } as NuxtConfig['nitro'],
    }))
    expect(result.prerender.ignore).toEqual(['/x', pattern, skip])
    expect(warnings).toContain('`prerender.ignore` is set in both `prerender` and `nitro.prerender`')
  })

  it('does not warn when only `nitro.prerender` sets a list', () => {
    const { result, warnings } = withWarnings(() => resolveConfig({ nitro: { prerender: { routes: ['/b'], crawlLinks: true } } as NuxtConfig['nitro'] }))
    expect(result.prerender).toStrictEqual({ routes: ['/b'], crawlLinks: true })
    expect(warnings).not.toContain('NUXT_B5042')
  })

  it('leaves the lists out when neither side sets them', () => {
    expect(resolveConfig({}).prerender).toStrictEqual({})
    expect(Object.keys(resolveConfig({}).prerender)).toStrictEqual([])
  })

  it('replaces the other `prerender` keys', () => {
    const options = resolveConfig({ prerender: { crawlLinks: false }, nitro: { prerender: { crawlLinks: true } } as NuxtConfig['nitro'] })
    expect(options.prerender).toEqual({ crawlLinks: true })
  })

  it('drops a list that is not an array', () => {
    const { result, warnings } = withWarnings(() => resolveConfig({
      prerender: { routes: '/a' } as unknown as NuxtConfig['prerender'],
      nitro: { prerender: { ignore: '/b' } } as unknown as NuxtConfig['nitro'],
    }))
    expect(result.prerender).toStrictEqual({})
    expect(warnings).toContain('`prerender.routes` was set to `"/a"`, but it has to be an array of routes')
    expect(warnings).toContain('`nitro.prerender.ignore` was set to `"/b"`, but it has to be an array of patterns or matchers')
  })

  it('keeps a valid list when the other slot holds an invalid value', () => {
    const { result } = withWarnings(() => resolveConfig({ prerender: { routes: ['/a'] }, nitro: { prerender: { routes: '/b' } } as unknown as NuxtConfig['nitro'] }))
    expect(result.prerender).toStrictEqual({ routes: ['/a'] })
  })

  it('keeps `tracingChannel` separate from `nitro.tracingChannel`', () => {
    const options = resolveConfig({ tracingChannel: true, nitro: { tracingChannel: { srvx: false } } as NuxtConfig['nitro'] })
    expect(options.tracingChannel).toEqual({ nuxt: true, srvx: true, h3: true, unstorage: true })
    expect((options.nitro as NitroConfig).tracingChannel).toEqual({ srvx: false })
  })

  it('guarantees the containers modules write into', () => {
    const plugins = ['~/server/plugin']
    const { nitro } = resolveConfig({ nitro: { plugins } })
    expect(nitro.plugins).toBe(plugins)
    expect(nitro).toMatchObject({ handlers: [], devHandlers: [] })
  })

  it.each<[NuxtConfig['nitroLegacy'], NuxtOptions['nitroLegacy']]>([
    [undefined, { imports: false, h3: false, specifiers: false, runtimeConfig: false, config: false }],
    [false, { imports: false, h3: false, specifiers: false, runtimeConfig: false, config: false }],
    [true, { imports: true, h3: true, specifiers: true, runtimeConfig: true, config: true }],
    [{ h3: false }, { imports: true, h3: false, specifiers: true, runtimeConfig: true, config: true }],
    [{}, { imports: true, h3: true, specifiers: true, runtimeConfig: true, config: true }],
  ])('resolves `nitroLegacy: %j`', (nitroLegacy, expected) => {
    expect(resolveConfig({ nitroLegacy }).nitroLegacy).toEqual(expected)
  })
})

describe('components', () => {
  const defaultDirs = [{ path: '~/components/global', global: true }, '~/components']

  it.each([
    ['unset', undefined, { dirs: defaultDirs }],
    ['true', true, { dirs: defaultDirs }],
    ['false', false, { dirs: [] }],
    ['a list of dirs', ['~/widgets'], { dirs: ['~/widgets'] }],
    ['global: true', { global: true }, { dirs: defaultDirs, global: true }],
    ['global: true with dirs undefined', { dirs: undefined, global: true }, { dirs: defaultDirs, global: true }],
    ['an empty list of dirs', { dirs: [] }, { dirs: [] }],
  ])('resolves %s', (_, components, expected) => {
    expect(resolveConfig({ components }).components).toEqual(expected)
  })
})

describe('imports', () => {
  const defaults = { autoImport: true, nativeInject: false, scan: true, global: false, polyfills: true, dirs: [], imports: [], presets: [], transform: {} }

  it.each<[NuxtConfig['imports'], NuxtOptions['imports']]>([
    [undefined, defaults],
    [{}, defaults],
    [{ autoImport: false, nativeInject: true, polyfills: false }, { ...defaults, autoImport: false, nativeInject: true, polyfills: false }],
    [{ dirs: ['utils/**'], presets: ['vue'], transform: { include: [/foo/] } }, { ...defaults, dirs: ['utils/**'], presets: ['vue'], transform: { include: [/foo/] } }],
    [{ virtualImports: ['#custom'], commentsDisable: ['@off'] }, { ...defaults, virtualImports: ['#custom'], commentsDisable: ['@off'] }],
  ])('resolves %j', (imports, expected) => {
    expect(resolveConfig({ imports }).imports).toEqual(expected)
  })

  it('does not share arrays with the config', () => {
    const config = { imports: { presets: [], dirs: [] } }
    const { imports } = resolveConfig(config)
    expect(imports.presets).not.toBe(config.imports.presets)
    expect(imports.dirs).not.toBe(config.imports.dirs)
  })
})

describe('pages', () => {
  it.each<[NuxtConfig['pages'], NuxtOptions['pages']]>([
    [undefined, {}],
    [true, { enabled: true }],
    [false, { enabled: false }],
    [{}, {}],
    [{ enabled: false }, { enabled: false }],
    [{ pattern: '**/*.vue' }, { pattern: ['**/*.vue'] }],
    [{ enabled: true, pattern: ['**/*.vue', '!**/*.spec.*', '**/*.vue'] }, { enabled: true, pattern: ['**/*.vue', '!**/*.spec.*'] }],
  ])('resolves %j', (pages, expected) => {
    expect(resolveConfig({ pages }).pages).toEqual(expected)
  })
})

describe('compiler', () => {
  it.each<[NuxtConfig['compiler'], NuxtOptions['compiler']]>([
    [undefined, { scan: true }],
    [{}, { scan: true }],
    [{ scan: false }, { scan: false }],
  ])('resolves %j', (compiler, expected) => {
    expect(resolveConfig({ compiler }).compiler).toEqual(expected)
  })
})

describe('devtools and telemetry', () => {
  beforeEach(() => {
    vi.stubEnv('NUXT_TELEMETRY_DISABLED', '')
  })

  afterEach(() => {
    vi.unstubAllEnvs()
  })

  it.each<[NuxtConfig['devtools'], NuxtOptions['devtools']]>([
    [undefined, { enabled: true }],
    [true, { enabled: true }],
    [false, { enabled: false }],
    [{ timeline: { enabled: true } }, { enabled: true, timeline: { enabled: true } }],
    [{ enabled: false, componentInspector: false }, { enabled: false, componentInspector: false }],
  ])('resolves `devtools: %j`', (devtools, expected) => {
    expect(resolveConfig({ devtools }).devtools).toEqual(expected)
  })

  it.each<[NuxtConfig['telemetry'], NuxtOptions['telemetry']]>([
    [undefined, {}],
    [true, { enabled: true }],
    [false, { enabled: false }],
    [{ seed: 'abc', consent: 1 }, { seed: 'abc', consent: 1 }],
    [{ enabled: false, seed: 'abc' }, { enabled: false, seed: 'abc' }],
  ])('resolves `telemetry: %j`', (telemetry, expected) => {
    expect(resolveConfig({ telemetry }).telemetry).toEqual(expected)
  })

  it.each<NuxtConfig['telemetry']>([undefined, true, { enabled: true, seed: 'abc' }])('disables `telemetry: %j` with `NUXT_TELEMETRY_DISABLED`', (telemetry) => {
    vi.stubEnv('NUXT_TELEMETRY_DISABLED', '1')
    expect(resolveConfig({ telemetry }).telemetry.enabled).toBe(false)
  })

  it('drops an `enabled` value that is not a boolean', () => {
    const { result, warnings } = withWarnings(() => resolveConfig({ devtools: { enabled: 'no' as never }, telemetry: { enabled: 'no', seed: 'abc' } }))
    expect(result.devtools).toEqual({ enabled: true })
    expect(result.telemetry).toEqual({ seed: 'abc' })
    expect(warnings).toContain('devtools.enabled')
    expect(warnings).toContain('telemetry.enabled')
  })
})

describe('compatibilityDate', () => {
  afterEach(() => {
    vi.unstubAllEnvs()
  })

  it('resolves a date string to a date map', () => {
    vi.stubEnv('COMPATIBILITY_DATE', '')
    expect(resolveConfig({ compatibilityDate: '2025-01-01' }).compatibilityDate).toEqual({ default: '2025-01-01' })
    expect(resolveConfig({}).compatibilityDate).toEqual({ default: '' })
  })

  it('takes dates from the environment when they are not configured', () => {
    vi.stubEnv('COMPATIBILITY_DATE', '2024-01-01')
    vi.stubEnv('COMPATIBILITY_DATE_CLOUDFLARE', '2024-06-01')
    expect(resolveConfig({}).compatibilityDate).toEqual({ default: '2024-01-01', cloudflare: '2024-06-01' })
    expect(resolveConfig({ compatibilityDate: { default: '2025-01-01', vercel: '2025-02-01' } }).compatibilityDate).toEqual({ default: '2025-01-01', cloudflare: '2024-06-01', vercel: '2025-02-01' })
  })
})

describe('webpack', () => {
  it('creates the objects that modules write into', () => {
    const { webpack, esbuild } = resolveConfig({})
    expect(webpack).toEqual({
      plugins: [],
      loaders: { esbuild: {}, file: {}, fontUrl: {}, imgUrl: {}, pugPlain: {}, vue: {}, css: {}, cssModules: {}, less: {}, sass: {}, scss: {}, stylus: {}, vueStyle: {} },
    })
    expect(esbuild).toEqual({ options: {} })
  })

  it('keeps the configured values', () => {
    const plugins = [{}]
    const { webpack } = resolveConfig({ webpack: { plugins, extractCSS: false, loaders: { vue: { compilerOptions: { comments: true } } } } })
    expect(webpack.plugins).toBe(plugins)
    expect(webpack.extractCSS).toBe(false)
    expect(webpack.loaders.vue).toEqual({ compilerOptions: { comments: true } })
  })

  it.each([true, false])('keeps `url: %s` on the css loaders', (url) => {
    const { result, warnings } = withWarnings(() => resolveConfig({ webpack: { loaders: { css: { url }, cssModules: { url } } } }))
    expect(result.webpack.loaders.css.url).toBe(url)
    expect(result.webpack.loaders.cssModules.url).toBe(url)
    expect(warnings).not.toContain('NUXT_B5041')
  })

  it('keeps `optimization: false` and `optimization.splitChunks: false`', () => {
    const { result, warnings } = withWarnings(() => [
      resolveConfig({ webpack: { optimization: false } }).webpack.optimization,
      resolveConfig({ webpack: { optimization: { splitChunks: false } } }).webpack.optimization,
    ])
    expect(result).toEqual([false, { splitChunks: false }])
    expect(warnings).not.toContain('NUXT_B5041')
  })

  it('removes invalid values with a warning', () => {
    const config = {
      webpack: {
        plugins: 'plugin',
        optimization: { splitChunks: 'all' },
        loaders: { css: { url: 'yes' }, cssModules: { modules: 'local' }, scss: 'scss' },
      },
      esbuild: { options: 'esnext' },
    } as unknown as NuxtConfig
    const { result, warnings } = withWarnings(() => resolveConfig(config))
    expect(result.webpack.plugins).toEqual([])
    expect(result.webpack.optimization).toEqual({})
    expect(result.webpack.loaders).toMatchObject({ css: {}, cssModules: {}, scss: {} })
    expect(result.esbuild.options).toEqual({})
    for (const path of ['webpack.plugins', 'webpack.optimization.splitChunks', 'webpack.loaders.css.url', 'webpack.loaders.cssModules.modules', 'webpack.loaders.scss', 'esbuild.options']) {
      expect(warnings).toContain(`\`${path}\` was set to`)
    }
  })
})

describe('builder', () => {
  const resolveBuilderOption = (builder: string) => resolveConfig({ builder }).builder

  it.each([
    ['vite', '@nuxt/vite-builder'],
    ['webpack', '@nuxt/webpack-builder'],
    ['rsbuild', '@nuxt/rsbuild-builder'],
    ['rspack', '@nuxt/rspack-builder'],
  ])('resolves the %s builder to %s, by short name and by package name', (name, expected) => {
    expect(resolveBuilderOption(name)).toBe(expected)
    expect(resolveBuilderOption(expected)).toBe(expected)
  })

  it('keeps the module specifier of a custom builder', () => {
    expect(resolveBuilderOption('my-custom-builder')).toBe('my-custom-builder')
  })

  it('defaults to the vite builder', () => {
    expect(resolveConfig({}).builder).toBe('@nuxt/vite-builder')
  })
})

describe('debug', () => {
  afterEach(() => {
    vi.unstubAllEnvs()
  })

  it.each<[NuxtConfig['debug'], string, unknown]>([
    [false, '', false],
    [false, '1', { perf: true }],
    [{ hooks: true }, 'quiet', { hooks: true, perf: 'quiet' }],
    [{ hooks: true }, '', { hooks: true }],
  ])('resolves %j with NUXT_DEBUG_PERF=%j', (debug, perf, expected) => {
    vi.stubEnv('NUXT_DEBUG_PERF', perf)
    expect((resolveConfig({ debug })).debug).toEqual(expected)
  })

  it('enables everything for `true`', () => {
    vi.stubEnv('NUXT_DEBUG_PERF', '')
    expect((resolveConfig({ debug: true })).debug).toMatchObject({ templates: true, hooks: { client: true, server: true }, perf: true })
  })
})

describe('router.options.sensitive', () => {
  it('defaults to `true` and respects an explicit `false` value', () => {
    expect((resolveConfig({})).router.options.sensitive).toBe(true)
    expect((resolveConfig({ router: { options: { sensitive: false } } })).router.options.sensitive).toBe(false)
  })
})

describe('vue.transformAssetUrls', () => {
  const defaultTags = {
    video: ['src', 'poster'],
    source: ['src'],
    img: ['src'],
    image: ['xlink:href', 'href'],
    use: ['xlink:href', 'href'],
  }

  it('merges the default tags into the tags of the structured form', () => {
    const options = resolveConfig({ vue: { transformAssetUrls: { includeAbsolute: true, tags: { BImg: ['src'], img: [] } } as never } })
    expect(options.vue.transformAssetUrls).toEqual({
      includeAbsolute: true,
      tags: { ...defaultTags, img: [], BImg: ['src'] },
    })
  })

  it.each<[string, Record<string, unknown>]>([
    ['base', { base: '/base/' }],
    ['includeAbsolute', { includeAbsolute: true }],
  ])('adds the default tags to the structured form given only %s', (_, transformAssetUrls) => {
    expect(resolveConfig({ vue: { transformAssetUrls: transformAssetUrls as never } }).vue.transformAssetUrls).toEqual({
      ...transformAssetUrls,
      tags: defaultTags,
    })
  })

  it('merges the tag map form over the default tags', () => {
    expect(resolveConfig({ vue: { transformAssetUrls: { img: ['data-src'], video: [] } } }).vue.transformAssetUrls).toEqual({
      ...defaultTags,
      img: ['data-src'],
      video: [],
    })
  })

  it('replaces tags that are not an object with the default tags, and says so', () => {
    const { result, warnings } = withWarnings(() => resolveConfig({ vue: { transformAssetUrls: { includeAbsolute: true, tags: 'src' } as never } }))
    expect(result.vue.transformAssetUrls).toEqual({ includeAbsolute: true, tags: defaultTags })
    expect(warnings).toContain('NUXT_B5041')
    expect(warnings).toContain('`vue.transformAssetUrls.tags` was set to')
  })
})

describe('devServer', () => {
  afterEach(() => {
    vi.unstubAllEnvs()
  })

  it('defaults `host` to undefined', () => {
    for (const key of ['NUXT_HOST', 'NITRO_HOST', 'HOST']) {
      vi.stubEnv(key, '')
    }
    expect((resolveConfig({})).devServer.host).toBeUndefined()
  })

  it.each<[string, NuxtConfig, string[] | true]>([
    ['defaults to an empty list', {}, []],
    ['includes devServer.host', {
      devServer: { host: 'my-machine.lan', allowedHosts: ['.example.com', 'my-machine.lan'] },
    }, ['.example.com', 'my-machine.lan']],
    ['includes devServer.host when no other option lists it', { devServer: { host: 'my-machine.lan' } }, ['my-machine.lan']],
    ['allows any host when devServer.allowedHosts is true', { devServer: { allowedHosts: true } }, true],
    ['leaves vite.server.allowedHosts to the builders', { vite: { server: { allowedHosts: true } } }, []],
  ])('`allowedHosts` %s', (_, config, expected) => {
    expect((resolveConfig(config)).devServer.allowedHosts).toEqual(expected)
  })
})

describe('postcss.order', () => {
  it('reports an unknown preset as an error and marks it as reported', () => {
    const error = vi.spyOn(console, 'error').mockImplementation(() => {})
    try {
      let thrown: any
      try {
        resolveConfig({ postcss: { order: 'unknown-preset' as never } })
      } catch (err) {
        thrown = err
      }
      expect(thrown.name).toBe('NUXT_B5015')
      expect(thrown[Symbol.for('nuxt.diagnostic.reported')]).toBe(true)
      expect(error).toHaveBeenCalledWith(expect.stringContaining('NUXT_B5015'))
    } finally {
      error.mockRestore()
    }
  })
})

describe('optimization keyed function options', () => {
  it('merges entries from the new and deprecated spellings and warns on deprecated config keys', () => {
    const { result, warnings } = withWarnings(() => resolveConfig({
      optimization: {
        keyedFunctions: [{ name: 'useCustom', source: '~/composables/custom', argumentLength: 2 }],
        keyedComposables: [{ name: 'useLegacy', source: '~/composables/legacy', argumentLength: 2 }],
        keyedFunctionFactories: [{ name: 'createUseCustom', source: '~/composables/custom', argumentLength: 2 }],
        keyedComposableFactories: [{ name: 'createUseLegacy', source: '~/composables/legacy', argumentLength: 2 }],
      },
    }))

    expect(result.optimization.keyedFunctions.map(f => f.name)).toContain('useFetch')
    expect(result.optimization.keyedFunctions.map(f => f.name)).toContain('useCustom')
    expect(result.optimization.keyedFunctions.map(f => f.name)).toContain('useLegacy')
    // eslint-disable-next-line @typescript-eslint/no-deprecated
    expect(result.optimization.keyedComposables).toBe(result.optimization.keyedFunctions)

    expect(result.optimization.keyedFunctionFactories.map(f => f.name)).toContain('createUseFetch')
    expect(result.optimization.keyedFunctionFactories.map(f => f.name)).toContain('createUseCustom')
    expect(result.optimization.keyedFunctionFactories.map(f => f.name)).toContain('createUseLegacy')
    // eslint-disable-next-line @typescript-eslint/no-deprecated
    expect(result.optimization.keyedComposableFactories).toBe(result.optimization.keyedFunctionFactories)

    expect(warnings).toContain('NUXT_B5054')
    expect(warnings).toContain('`optimization.keyedComposables` is deprecated.')
    expect(warnings).toContain('`optimization.keyedComposableFactories` is deprecated.')
  })

  it('resolves new-only configuration without deprecation warnings', () => {
    const custom = { name: 'useCustom', source: '~/composables/custom', argumentLength: 2 }
    const factory = { name: 'createUseCustom', source: '~/composables/custom', argumentLength: 2 }
    const { result, warnings } = withWarnings(() => resolveConfig({
      optimization: {
        keyedFunctions: [custom],
        keyedFunctionFactories: [factory],
      },
    }))

    expect(result.optimization.keyedFunctions).toEqual(expect.arrayContaining([
      { name: 'useFetch', source: '#app/composables/fetch', argumentLength: 3 },
      custom,
    ]))
    expect(result.optimization.keyedFunctionFactories).toEqual(expect.arrayContaining([
      { name: 'createUseFetch', source: '#app/composables/fetch', argumentLength: 3 },
      factory,
    ]))
    expect(warnings).not.toContain('NUXT_B5054')
  })

  it('keeps module mutations and reassignments in sync across old and new spellings', () => {
    const result = resolveConfig({})

    // eslint-disable-next-line @typescript-eslint/no-deprecated
    result.optimization.keyedComposables.push({ name: 'useFromLegacyPush', source: '~/composables/a', argumentLength: 2 })
    result.optimization.keyedFunctions.push({ name: 'useFromNewPush', source: '~/composables/b', argumentLength: 2 })
    expect(result.optimization.keyedFunctions.map(f => f.name)).toEqual(expect.arrayContaining(['useFromLegacyPush', 'useFromNewPush']))
    // eslint-disable-next-line @typescript-eslint/no-deprecated
    expect(result.optimization.keyedComposables.map(f => f.name)).toEqual(expect.arrayContaining(['useFromLegacyPush', 'useFromNewPush']))

    // eslint-disable-next-line @typescript-eslint/no-deprecated
    result.optimization.keyedComposables = result.optimization.keyedComposables.filter(f => f.name !== 'useFetch')
    expect(result.optimization.keyedFunctions.map(f => f.name)).not.toContain('useFetch')

    result.optimization.keyedFunctions = [...result.optimization.keyedFunctions, { name: 'useReassigned', source: '~/composables/c', argumentLength: 2 }]
    // eslint-disable-next-line @typescript-eslint/no-deprecated
    expect(result.optimization.keyedComposables.map(f => f.name)).toContain('useReassigned')

    // eslint-disable-next-line @typescript-eslint/no-deprecated
    result.optimization.keyedComposableFactories.push({ name: 'createFromLegacy', source: '~/composables/a', argumentLength: 2 })
    result.optimization.keyedFunctionFactories.push({ name: 'createFromNew', source: '~/composables/b', argumentLength: 2 })
    expect(result.optimization.keyedFunctionFactories.map(f => f.name)).toEqual(expect.arrayContaining(['createFromLegacy', 'createFromNew']))
    // eslint-disable-next-line @typescript-eslint/no-deprecated
    expect(result.optimization.keyedComposableFactories.map(f => f.name)).toEqual(expect.arrayContaining(['createFromLegacy', 'createFromNew']))

    // eslint-disable-next-line @typescript-eslint/no-deprecated
    result.optimization.keyedComposableFactories = result.optimization.keyedComposableFactories.filter(f => f.name !== 'createUseFetch')
    expect(result.optimization.keyedFunctionFactories.map(f => f.name)).not.toContain('createUseFetch')
  })
})

describe('features.inlineStyles', () => {
  const predicate = (id?: string) => !!id && id.endsWith('.vue')

  it.each<[string, NuxtConfig, boolean | typeof predicate]>([
    ['defaults to false when ssr is false', { ssr: false }, false],
    ['stays false when ssr is false and inlineStyles is false', { ssr: false, features: { inlineStyles: false } }, false],
    ['keeps true when ssr is false and inlineStyles is true', { ssr: false, features: { inlineStyles: true } }, true],
    ['keeps a predicate when ssr is false', { ssr: false, features: { inlineStyles: predicate } }, predicate],
    ['stays false in dev even when inlineStyles is true', { dev: true, ssr: false, features: { inlineStyles: true } }, false],
    ['stays false when ssr is true and inlineStyles is false', { ssr: true, features: { inlineStyles: false } }, false],
  ])('%s', (_, config, expected) => {
    expect(resolveConfig(config).features.inlineStyles).toBe(expected)
  })
})

describe('resolved options', () => {
  const isMutable = (value: unknown): value is Record<string, unknown> => !!value && typeof value === 'object' && !(value instanceof RegExp)

  function collectObjects (value: unknown, objects = new Set<object>()) {
    if (isMutable(value) && !objects.has(value)) {
      objects.add(value)
      for (const key in value) {
        collectObjects(value[key], objects)
      }
    }
    return objects
  }

  function findShared (value: unknown, objects: Set<object>, path = ''): string[] {
    if (!isMutable(value)) {
      return []
    }
    if (objects.has(value)) {
      return [path]
    }
    return Object.keys(value).flatMap(key => findShared(value[key], objects, path ? `${path}.${key}` : key))
  }

  it('share no objects or arrays between two resolutions', () => {
    const objects = collectObjects(resolveConfig({ rootDir: '/project' }))
    expect(findShared(resolveConfig({ rootDir: '/project' }), objects)).toEqual([])
  })
})
