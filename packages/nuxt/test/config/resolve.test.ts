import { mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import process from 'node:process'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { join, normalize, resolve } from 'pathe'
import type { NuxtConfig, NuxtOptions } from '@nuxt/schema'

import { resolveNuxtOptions } from '../../src/config/index.ts'

const existingPaths = new Set<string>()

vi.mock('node:fs', async importOriginal => ({
  ...await importOriginal<typeof import('node:fs')>(),
  existsSync: (id: string) => existingPaths.has(id) || id.endsWith('app'),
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
  it.each<[unknown, number]>([
    [undefined, 4],
    [4, 4],
    [5, 5],
    [3, 3],
    ['5', 4],
  ])('resolves %j to %j', (compatibilityVersion, expected) => {
    expect(resolveConfig({ future: { compatibilityVersion: compatibilityVersion as 5 } }).future.compatibilityVersion).toBe(expected)
  })

  it.each<[4 | 5, Record<string, boolean | string>]>([
    [4, { 'vue.optionsApi': true, 'router.options.sensitive': false, 'experimental.typedPages': false, 'experimental.asyncCallHook': true, 'experimental.payloadExtraction': true, 'experimental.inlineErrorRendering': false, 'experimental.staticRoutes': false, 'experimental.early404': false }],
    [5, { 'vue.optionsApi': false, 'router.options.sensitive': true, 'experimental.typedPages': true, 'experimental.asyncCallHook': false, 'experimental.payloadExtraction': 'client', 'experimental.inlineErrorRendering': true, 'experimental.staticRoutes': true, 'experimental.early404': true }],
  ])('decides the defaults of other options when set to %j', (compatibilityVersion, expected) => {
    const options = resolveConfig({ future: { compatibilityVersion } })
    const read = (path: string) => path.split('.').reduce<any>((value, key) => value[key], options)
    expect(Object.fromEntries(Object.keys(expected).map(path => [path, read(path)]))).toEqual(expected)
  })
})

describe('future.typescriptBundlerResolution', () => {
  it.each<[NuxtConfig, boolean, string | false]>([
    [{}, true, false],
    // eslint-disable-next-line @typescript-eslint/no-deprecated
    [{ future: { typescriptBundlerResolution: true } }, true, false],
    // eslint-disable-next-line @typescript-eslint/no-deprecated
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
  it.each<[string, NuxtConfig, string]>([
    ['`builder` when compatibilityVersion is 5', { future: { compatibilityVersion: 5 } }, 'builder'],
    ['`chokidar-granular` when srcDir is rootDir', { srcDir: '/test', rootDir: '/test' }, 'chokidar-granular'],
    ['`chokidar` when srcDir is not rootDir', { srcDir: 'src/', rootDir: '/test' }, 'chokidar'],
    ['an explicit value', { future: { compatibilityVersion: 5 }, experimental: { watcher: 'parcel' } }, 'parcel'],
  ])('resolves `watcher` to %s', (_, config, expected) => {
    expect(resolveConfig(config).experimental.watcher).toBe(expected)
  })

  it.each([
    [{}, false, false],
    [{ staticRoutes: true }, true, true],
    [{ staticRoutes: true, early404: false }, true, false],
    [{ early404: true }, false, true],
  ])('resolves `staticRoutes` and `early404` from %j', (experimental, staticRoutes, early404) => {
    const result = resolveConfig({ experimental })
    expect(result.experimental.staticRoutes).toBe(staticRoutes)
    expect(result.experimental.early404).toBe(early404)
  })

  it.each([
    [{}, true, true],
    [{ early404: false }, true, false],
    [{ staticRoutes: false }, false, false],
    [{ staticRoutes: false, early404: true }, false, true],
  ])('resolves `staticRoutes` and `early404` under compatibilityVersion 5 from %j', (experimental, staticRoutes, early404) => {
    const result = resolveConfig({ future: { compatibilityVersion: 5 }, experimental })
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
    [undefined, true],
    [false, false],
  ])('resolves `parseErrorData: %j` to %j', (parseErrorData, expected) => {
    expect(resolveConfig({ experimental: { parseErrorData } }).experimental.parseErrorData).toBe(expected)
  })

  it('disables `nitroViteEnvironment`, and says so when it is enabled', () => {
    const { result, warnings } = withWarnings(() => resolveConfig({ experimental: { nitroViteEnvironment: true } }))
    expect(result.experimental.nitroViteEnvironment).toBe(false)
    expect(warnings).toContain('NUXT_B5039')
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
    [{ experimental: { watcher: 'fsevents' as never } }, options => options.experimental.watcher, 'chokidar', '`experimental.watcher` was set to `"fsevents"`, but it has to be one of'],
    [{ experimental: { typedPages: 'on' as never } }, options => options.experimental.typedPages, false, '`experimental.typedPages` was set to `"on"`, but it has to be a boolean'],
  ])('replaces %j with the default and warns', (config, read, expected, warning) => {
    const { result, warnings } = withWarnings(() => resolveConfig(config))
    expect(read(result)).toEqual(expected)
    expect(warnings).toContain('NUXT_B5041')
    expect(warnings).toContain(warning)
  })

  it.each<[NuxtConfig, (options: NuxtOptions) => unknown, unknown]>([
    [{ dir: { pages: ['pages'] as never } }, options => options.dir.pages, ['pages']],
    [{ router: 'hash' as never }, options => options.router, 'hash'],
    [{ logLevel: 'loud' as never }, options => options.logLevel, 'loud'],
    // eslint-disable-next-line @typescript-eslint/no-deprecated
    [{ unhead: { legacy: 'yes' as never } }, options => options.unhead.legacy, false],
  ])('keeps the value `NuxtConfigSchema` resolves %j to, without warning', (config, read, expected) => {
    const { result, warnings } = withWarnings(() => resolveConfig(config))
    expect(read(result)).toEqual(expected)
    expect(warnings).not.toContain('NUXT_B5041')
  })

  it.each<[string, NuxtConfig]>([
    ['an empty config', {}],
    ['keys set to undefined', { ssr: undefined, appId: undefined, router: undefined }],
    ['valid values', { ssr: false, appId: 'my-app', dir: { pages: 'routes' }, router: { options: { hashMode: true } } }],
  ])('does not warn about %s', (_, config) => {
    expect(withWarnings(() => resolveConfig(config)).warnings).not.toContain('NUXT_B5041')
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
    ['global: true with dirs undefined', { dirs: undefined, global: true }, { dirs: undefined, global: true }],
    ['an empty list of dirs', { dirs: [] }, { dirs: [] }],
  ])('resolves %s', (_, components, expected) => {
    expect(resolveConfig({ components }).components).toEqual(expected)
  })
})

describe('imports', () => {
  const defaults = { autoImport: true, scan: true, global: false, polyfills: true, dirs: [], imports: [], presets: [], transform: {} }

  it.each<[NuxtConfig['imports'], NuxtOptions['imports']]>([
    [undefined, defaults],
    [{}, defaults],
    [{ autoImport: false, polyfills: false }, { ...defaults, autoImport: false, polyfills: false }],
    [{ dirs: ['utils/**'], presets: ['vue'], transform: { include: [/foo/] } }, { ...defaults, dirs: ['utils/**'], presets: ['vue'], transform: { include: [/foo/] } }],
    [{ virtualImports: ['#custom'], commentsDisable: ['@off'] }, { ...defaults, virtualImports: ['#custom'], commentsDisable: ['@off'] }],
  ])('resolves %j', (imports, expected) => {
    expect(resolveConfig({ imports }).imports).toEqual(expected)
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

describe('webpack', () => {
  it.each([true, false])('keeps `url: %s` on the css loaders', (url) => {
    const { result, warnings } = withWarnings(() => resolveConfig({ webpack: { loaders: { css: { url }, cssModules: { url } } } }))
    expect(result.webpack.loaders.css.url).toBe(url)
    expect(result.webpack.loaders.cssModules.url).toBe(url)
    expect(result.webpack.loaders.css.importLoaders).toBe(0)
    expect(result.webpack.loaders.cssModules.modules).toEqual({ localIdentName: '[local]_[hash:base64:5]' })
    expect(warnings).not.toContain('NUXT_B5041')
  })

  it('merges a partial css loader `url` object with the default filter', () => {
    const { css } = resolveConfig({ webpack: { loaders: { css: { url: {} } } } }).webpack.loaders
    expect(css.url).toEqual({ filter: expect.any(Function) })
  })

  it('keeps `optimization: false`', () => {
    const { result, warnings } = withWarnings(() => resolveConfig({ webpack: { optimization: false } }))
    expect(result.webpack.optimization).toBe(false)
    expect(warnings).not.toContain('NUXT_B5041')
  })

  it('keeps `optimization.splitChunks: false`', () => {
    const { optimization } = resolveConfig({ webpack: { optimization: { splitChunks: false } } }).webpack
    expect(optimization).toMatchObject({ splitChunks: false, runtimeChunk: 'single', minimize: true })
  })

  it('ignores `vue.propsDestructure`, and keeps a value set on the loader', () => {
    expect(resolveConfig({ vue: { propsDestructure: false } }).webpack.loaders.vue.propsDestructure).toBe(true)
    expect(resolveConfig({ webpack: { loaders: { vue: { propsDestructure: false } } } }).webpack.loaders.vue.propsDestructure).toBe(false)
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
  it.each<[4 | 5, boolean | undefined, boolean]>([
    [5, undefined, true],
    [4, undefined, false],
    [5, false, false],
    [4, true, true],
  ])('resolves for compatibilityVersion %j and an explicit value of %j', (compatibilityVersion, sensitive, expected) => {
    expect(resolveConfig({ future: { compatibilityVersion }, router: { options: { sensitive } } }).router.options.sensitive).toBe(expected)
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
    ['includes devServer.host and vite.server.allowedHosts', {
      devServer: { host: 'my-machine.lan', allowedHosts: ['.example.com'] },
      vite: { server: { allowedHosts: ['proxy.test', 'my-machine.lan'] } },
    }, ['.example.com', 'proxy.test', 'my-machine.lan']],
    ['includes devServer.host when no other option lists it', { devServer: { host: 'my-machine.lan' } }, ['my-machine.lan']],
    ['allows any host when devServer.allowedHosts is true', { devServer: { allowedHosts: true } }, true],
    ['allows any host when vite.server.allowedHosts is true', { vite: { server: { allowedHosts: true } } }, true],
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

describe('vite.cacheDir', () => {
  afterEach(() => {
    existingPaths.clear()
  })

  it.each<[string, NuxtConfig, string]>([
    ['under workspaceDir when rootDir matches workspaceDir', { rootDir: '/project', workspaceDir: '/project' }, resolve('/project', 'node_modules/.cache/vite')],
    ['under workspaceDir when nested rootDir has no node_modules', { rootDir: '/project/src', workspaceDir: '/project' }, resolve('/project', 'node_modules/.cache/vite/src')],
    ['per app in a workspace', { rootDir: '/project/apps/foo', workspaceDir: '/project' }, resolve('/project', 'node_modules/.cache/vite/apps/foo')],
    ['per app in a workspace, without collisions', { rootDir: '/project/apps_foo', workspaceDir: '/project' }, resolve('/project', 'node_modules/.cache/vite/apps_foo')],
    ['under rootDir when workspaceDir is not an ancestor', { rootDir: '/project/src', workspaceDir: '/project/src/nested' }, resolve('/project/src', 'node_modules/.cache/vite')],
    ['to an explicit vite.cacheDir', { rootDir: '/project/src', workspaceDir: '/project', vite: { cacheDir: '/custom/cache' } }, '/custom/cache'],
  ])('resolves %s', (_, config, expected) => {
    expect((resolveConfig(config)).vite.cacheDir).toBe(expected)
  })

  it('resolves under rootDir when it has its own node_modules', () => {
    existingPaths.add(resolve('/project/apps/foo', 'node_modules'))
    expect((resolveConfig({ rootDir: '/project/apps/foo', workspaceDir: '/project' })).vite.cacheDir).toBe(resolve('/project/apps/foo', 'node_modules/.cache/vite'))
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

describe('nitro.prerender.routes', () => {
  const prerenderRoutes = (config: NuxtConfig) => (resolveConfig(config).nitro as { prerender?: { routes?: unknown[] } }).prerender?.routes

  it('keeps `generate.routes` for the Nitro v3 builder', () => {
    expect(prerenderRoutes({ _nitroMajor: 3, generate: { routes: ['/a', '/b'] } } as NuxtConfig)).toEqual(['/a', '/b'])
  })

  it('adds them to `prerender.routes` without repeating a route', () => {
    expect(prerenderRoutes({ _nitroMajor: 3, generate: { routes: ['/a', '/b'] }, prerender: { routes: ['/b', '/c'] } } as NuxtConfig)).toEqual(['/b', '/c', '/a'])
  })

  it('leaves them to the nitropack builder', () => {
    expect(prerenderRoutes({ _nitroMajor: 2, generate: { routes: ['/a'] } } as NuxtConfig)).toBeUndefined()
  })

  it('leaves them to a custom server builder', () => {
    expect(prerenderRoutes({ _nitroMajor: 3, server: { builder: 'vite' }, generate: { routes: ['/a'] } } as NuxtConfig)).toBeUndefined()
  })
})

describe('nitro.prerender', () => {
  const nitroPrerender = (config: NuxtConfig) => (resolveConfig(config).nitro as { prerender?: Record<string, unknown> }).prerender

  it('combines `prerender.routes` and `nitro.prerender.routes`, deduplicated', () => {
    const { result, warnings } = withWarnings(() => nitroPrerender({
      prerender: { routes: ['/a', '/b'] },
      nitro: { prerender: { routes: ['/b', '/c'] } } as never,
    }))
    expect(result?.routes).toEqual(['/a', '/b', '/c'])
    expect(warnings.match(/NUXT_B5042/g)).toHaveLength(1)
    expect(warnings).toContain('`prerender.routes` is set in both `prerender` and `nitro.prerender`')
  })

  it('combines `prerender.ignore` by identity', () => {
    const pattern = /^\/a/
    const skip = (path: string) => path === '/b'
    const { result, warnings } = withWarnings(() => nitroPrerender({
      prerender: { ignore: ['/x', pattern] },
      nitro: { prerender: { ignore: [pattern, skip] } } as never,
    }))
    expect(result?.ignore).toEqual(['/x', pattern, skip])
    expect(warnings).toContain('`prerender.ignore` is set in both `prerender` and `nitro.prerender`')
  })

  it('does not warn when only one side sets a list', () => {
    const { result, warnings } = withWarnings(() => nitroPrerender({
      prerender: { ignore: ['/x'] },
      nitro: { prerender: { routes: ['/b'], crawlLinks: true } } as never,
    }))
    expect(result).toStrictEqual({ ignore: ['/x'], routes: ['/b'], crawlLinks: true })
    expect(warnings).not.toContain('NUXT_B5042')
  })

  it('replaces the other `prerender` keys', () => {
    expect(nitroPrerender({ prerender: { crawlLinks: false }, nitro: { prerender: { crawlLinks: true } } as never })).toEqual({ crawlLinks: true })
  })
})

describe('nitro.runtimeConfig', () => {
  it('is merged into `runtimeConfig`, which it shares', () => {
    const options = resolveConfig({
      runtimeConfig: { secret: 'a', public: { fromNuxt: true } },
      nitro: { runtimeConfig: { public: { fromNitro: true } } } as never,
    })
    expect(options.runtimeConfig).toMatchObject({ secret: 'a', public: { fromNuxt: true, fromNitro: true } })
    expect(options.runtimeConfig).not.toHaveProperty('nitro')
    expect((options.nitro as { runtimeConfig?: unknown }).runtimeConfig).toBe(options.runtimeConfig)
  })

  it('gives an empty value the same fallback as a top-level one', () => {
    const options = resolveConfig({
      runtimeConfig: { token: null, public: { key: undefined } } as never,
      nitro: { runtimeConfig: { other: null, public: { nitroKey: undefined, list: [null] } } } as never,
    })
    expect(options.runtimeConfig).toMatchObject({ token: null, other: null, public: { key: '', nitroKey: '', list: [null] } })
  })

  it('keeps a relative `app.baseURL`', () => {
    expect(resolveConfig({ app: { baseURL: './' } }).runtimeConfig.app.baseURL).toBe('./')
  })
})

describe('tracingChannel', () => {
  it('is kept separate from `nitro.tracingChannel`', () => {
    const options = resolveConfig({ tracingChannel: true, nitro: { tracingChannel: { srvx: false } } as never })
    expect(options.tracingChannel).toEqual({ nuxt: true, srvx: true, h3: true, unstorage: true })
    expect((options.nitro as { tracingChannel?: unknown }).tracingChannel).toEqual({ srvx: false })
  })
})

describe('_nitroMajor', () => {
  let rootDir: string

  afterEach(() => {
    rmSync(rootDir, { recursive: true, force: true })
  })

  function declare (dependencies: Record<string, string>) {
    rootDir = realpathSync(mkdtempSync(join(tmpdir(), 'nuxt-nitro-major-')))
    writeFileSync(join(rootDir, 'package.json'), JSON.stringify({ dependencies }))
    return { rootDir, workspaceDir: rootDir }
  }

  const declareNitro = () => declare({ nitro: '^3.0.0' })

  it('is 2 when `server.builder` is `@nuxt/nitropack-server`, whatever the project depends on', () => {
    const server = { builder: '@nuxt/nitropack-server' }
    const options = resolveConfig({ ...declareNitro(), server })
    expect(options._nitroMajor).toBe(2)
    expect(options.nitroLegacy).toEqual({ imports: false, h3: false, specifiers: false, runtimeConfig: false, config: false })
    expect(resolveConfig({ rootDir, workspaceDir: rootDir, server, _nitroMajor: 3 } as NuxtConfig)._nitroMajor).toBe(2)
  })

  it.each<Record<string, string>>([{}, { nitropack: '^2.13.0' }])('is 3 when `server.builder` is `@nuxt/nitro-v3-server` and the project depends on %j', (dependencies) => {
    const server = { builder: '@nuxt/nitro-v3-server' }
    const options = resolveConfig({ ...declare(dependencies), server })
    expect(options._nitroMajor).toBe(3)
    expect(options.nitroLegacy).toEqual({ imports: true, h3: true, specifiers: true, runtimeConfig: true, config: true })
    expect(resolveConfig({ rootDir, workspaceDir: rootDir, server, _nitroMajor: 2 } as NuxtConfig)._nitroMajor).toBe(3)
  })

  it.each<[string, NuxtConfig['server']]>([
    ['the default server builder', undefined],
    ['`nitro`', { builder: 'nitro' }],
    ['`@nuxt/nitro-server`', { builder: '@nuxt/nitro-server' }],
    ['a builder object', { builder: { bundle: async () => {} } }],
  ])('reads the dependencies for %s', (_name, server) => {
    expect(resolveConfig({ ...declareNitro(), server })._nitroMajor).toBe(3)
  })
})

describe('nitroLegacy', () => {
  const enabled = { imports: true, h3: true, specifiers: true, runtimeConfig: true, config: true }
  const disabled = { imports: false, h3: false, specifiers: false, runtimeConfig: false, config: false }

  it.each<[NuxtConfig, NuxtOptions['nitroLegacy']]>([
    [{ _nitroMajor: 2 } as NuxtConfig, disabled],
    [{ _nitroMajor: 3 } as NuxtConfig, enabled],
    [{ _nitroMajor: 3, future: { compatibilityVersion: 5 } } as NuxtConfig, disabled],
    [{ _nitroMajor: 3, experimental: { nitroAutoImports: false } } as NuxtConfig, { ...enabled, imports: false }],
    [{ _nitroMajor: 3, nitroLegacy: false } as NuxtConfig, disabled],
    [{ _nitroMajor: 2, nitroLegacy: true } as NuxtConfig, enabled],
    [{ _nitroMajor: 2, nitroLegacy: { h3: false } } as NuxtConfig, { ...enabled, h3: false }],
    [{ _nitroMajor: 2, nitroLegacy: {} } as NuxtConfig, enabled],
  ])('resolves %j to every toggle', (config, expected) => {
    expect(resolveConfig(config).nitroLegacy).toEqual(expected)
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
})
