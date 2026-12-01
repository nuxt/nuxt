import process from 'node:process'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { normalize } from 'pathe'
import type { NuxtConfig, NuxtOptions } from '@nuxt/schema'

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
    expect(result.experimental.asyncCallHook).toBe(false)
    expect(result.vue.optionsApi).toBe(false)
  })
})

describe('experimental', () => {
  it('defaults `watcher` to `builder` and respects an explicit value', () => {
    expect((resolveConfig({ srcDir: '/test', rootDir: '/test' })).experimental.watcher).toBe('builder')
    expect((resolveConfig({ experimental: { watcher: 'parcel' } })).experimental.watcher).toBe('parcel')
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
    [undefined, false],
    [false, true],
  ])('forces `parseErrorData` on when set to %j, warning: %j', (parseErrorData, warns) => {
    const { result, warnings } = withWarnings(() => resolveConfig({ experimental: { parseErrorData } }))
    // eslint-disable-next-line @typescript-eslint/no-deprecated
    expect(result.experimental.parseErrorData).toBe(true)
    expect(warnings.includes('NUXT_B5016')).toBe(warns)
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
