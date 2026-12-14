import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'pathe'
import type { NuxtConfig } from '@nuxt/schema'

export const tmp = realpathSync(mkdtempSync(join(tmpdir(), 'nuxt-options-')))
export const rootDir = join(tmp, 'project')
const rootDirWithoutApp = join(tmp, 'project-without-app')
const rootDirWithNitro = join(tmp, 'project-with-nitro')
const workspaceWithNitro = join(tmp, 'workspace-with-nitro')
const rootDirInWorkspace = join(workspaceWithNitro, 'apps/web')
mkdirSync(join(rootDir, 'app'), { recursive: true })
mkdirSync(rootDirWithoutApp, { recursive: true })
mkdirSync(join(rootDirWithNitro, 'app'), { recursive: true })
writeFileSync(join(rootDirWithNitro, 'package.json'), JSON.stringify({ dependencies: { nitro: 'latest' } }))
mkdirSync(join(rootDirInWorkspace, 'app'), { recursive: true })
writeFileSync(join(workspaceWithNitro, 'package.json'), JSON.stringify({ devDependencies: { nitro: 'latest' } }))

export function removeTmp () {
  rmSync(tmp, { recursive: true, force: true })
}

/** `nuxt.config` inputs covering the options whose resolution depends on the input. */
export const cases: Record<string, NuxtConfig> = {
  'dev': { dev: true },
  'test': { test: true },
  'ssr disabled': { ssr: false },
  'webpack builder': { builder: 'webpack' },
  'rspack builder': { builder: 'rspack' },
  'rsbuild builder': { builder: 'rsbuild' },
  'custom builder object': { builder: { bundle: async () => {} } },
  'vite server builder': { server: { builder: 'vite' } },
  'no app directory': { rootDir: rootDirWithoutApp, workspaceDir: rootDirWithoutApp },
  'custom srcDir': { srcDir: 'src' },
  'custom buildDir': { buildDir: 'build' },
  'custom serverDir and dirs': { serverDir: 'api', dir: { app: 'client', public: 'static', modules: 'mods', shared: 'common' } },
  'components disabled': { components: false },
  'components as array': { components: ['~/widgets'] },
  'components as object': { components: { global: true } },
  'imports options': { imports: { autoImport: false, scan: false, dirs: ['utils/**'], transform: { include: [/foo/] } } },
  'compiler scan disabled': { compiler: { scan: false } },
  'pages enabled': { pages: true },
  'pages as object': { pages: { pattern: ['**/*.vue'] } },
  'devtools enabled': { devtools: { enabled: true } },
  'sourcemap enabled': { sourcemap: true },
  'sourcemap disabled': { sourcemap: false },
  'sourcemap object': { sourcemap: { client: 'hidden' } },
  'debug enabled': { debug: true },
  'debug object': { debug: { templates: true } },
  'modules with falsy entries': { modules: ['a', false, null, undefined, ['b', { c: 1 }], [undefined as never, {}]] as NuxtConfig['modules'] },
  'spaLoadingTemplate path': { spaLoadingTemplate: 'loading.html' },
  'spaLoadingTemplate enabled': { spaLoadingTemplate: true },
  'head with viewport': { app: { head: { meta: [{ name: 'viewport', content: 'width=500' }], charset: 'latin1' } } },
  // eslint-disable-next-line @typescript-eslint/no-deprecated
  'root and teleport ids disabled': { app: { rootId: false as never, teleportId: false } },
  'root and teleport attrs ids disabled': { app: { rootAttrs: { id: false }, teleportAttrs: { id: false } } },
  'root and teleport ids undefined': { app: { rootAttrs: { id: undefined }, teleportAttrs: { id: undefined } } },
  'root and teleport ids customised': { app: { rootAttrs: { id: 'app', class: 'root' }, teleportAttrs: { id: 'modals' } } },
  'view transitions in app': { app: { viewTransition: true } },
  'view transitions in experimental': { experimental: { viewTransition: { enabled: 'always', types: ['slide'] } } },
  'base URL and assets dir': { app: { baseURL: '/base/', buildAssetsDir: 'assets', cdnURL: 'https://cdn.example.com' } },
  'inline styles disabled': { features: { inlineStyles: false } },
  'no scripts enabled': { features: { noScripts: true } },
  'route chunk error legacy true': { experimental: { emitRouteChunkError: true as never } },
  'route chunk error legacy reload': { experimental: { emitRouteChunkError: 'reload' as never } },
  'component islands local': { experimental: { componentIslands: 'local' } },
  'component islands local and remote': { experimental: { componentIslands: 'local+remote' } },
  'payload extraction enabled': { experimental: { payloadExtraction: true } },
  'ssr streaming enabled': { experimental: { ssrStreaming: true } },
  'nitro vite environment with webpack': { builder: 'webpack', experimental: { nitroViteEnvironment: true } },
  'prerender error pages': { experimental: { prerenderErrorPages: [404, 200, 500] } },
  'postcss order preset': { postcss: { order: 'cssnanoLast' } },
  'typescript hoist disabled': { typescript: { hoist: false as never, builder: 'vite' } },
  'tracing channel enabled': { tracingChannel: true },
  'tracing channel in nitro': { tracingChannel: { h3: false }, nitro: { tracingChannel: { srvx: false } } as never },
  'runtime config in nitro': { app: { baseURL: './' }, runtimeConfig: { secret: 'a', public: { fromNuxt: true } }, nitro: { runtimeConfig: { token: null, public: { fromNitro: true } } } as never },
  'nitro legacy enabled': { nitroLegacy: true },
  'nitro legacy object': { nitroLegacy: { h3: false } },
  'analyze enabled': { build: { analyze: true } },
  'aliases, ignore, extensions and watch': { alias: { '#custom': '/custom' }, ignore: ['**/*.foo'], ignorePrefix: '_', extensions: ['.md'], watch: ['a', /b/] },
  'allowed hosts': { devServer: { host: 'example.com', allowedHosts: ['a.example.com'] }, vite: { server: { allowedHosts: ['b.example.com'] } } },
  // eslint-disable-next-line @typescript-eslint/no-deprecated
  'route rules and prerender': { routeRules: { '/a': { ssr: false } }, prerender: { routes: ['/a'] } as never, nitro: { routeRules: { '/b': { prerender: true } }, prerender: { crawlLinks: true } } },
  'prerender lists in both prerender and nitro': { prerender: { routes: ['/a', '/b'], ignore: ['/skip'] }, nitro: { prerender: { routes: ['/b', '/c'], ignore: ['/also-skip'] } as never } },
  'runtime config': { runtimeConfig: { secret: null as never, public: { value: undefined as never, nested: { value: null as never } } } },
  'vue options': { vue: { compilerOptions: { comments: true }, propsDestructure: false, transformAssetUrls: { img: ['data-src'] } } },
  'structured vue asset urls': { vue: { transformAssetUrls: { includeAbsolute: true, tags: { BImg: ['src'] } } as never } },
  'vite overrides': { vite: { root: '/custom-root', mode: 'staging', define: { FOO: '1' }, optimizeDeps: { exclude: ['x'] }, build: { assetsDir: 'static' } } },
  'webpack overrides': { builder: 'webpack', webpack: { analyze: false, cssSourceMap: true, optimizeCSS: false, loaders: { scss: {} } } },
  'compatibility version 4': { future: { compatibilityVersion: 4 } },
  'compatibility version 5': { future: { compatibilityVersion: 5 } },
  'compatibility version 5 in dev': { dev: true, future: { compatibilityVersion: 5 } },
  'compatibility version 5 without app directory': { rootDir: rootDirWithoutApp, workspaceDir: rootDirWithoutApp, future: { compatibilityVersion: 5 } },
  'compatibility version 5 with ssr disabled': { ssr: false, future: { compatibilityVersion: 5 } },
  'compatibility version 5 with explicit options': {
    future: { compatibilityVersion: 5 },
    vue: { optionsApi: true },
    router: { options: { sensitive: false } },
    postcss: { plugins: { autoprefixer: { grid: true }, cssnano: {} } },
    experimental: { typedPages: false, asyncCallHook: true, nitroAutoImports: true, payloadExtraction: true, watcher: 'parcel' },
  },
  'typescript bundler resolution from tsconfig': { typescript: { tsConfig: { compilerOptions: { moduleResolution: 'node' } } } },
  'typescript bundler resolution from experimental': { experimental: { typescriptBundlerResolution: false } as never },
  'log level verbose': { logLevel: 'verbose' },
  'invalid log level': { logLevel: 'loud' as never },
  'invalid watcher': { experimental: { watcher: 'fsevents' as never } },
  'invalid booleans': { ssr: 'yes' as never, dev: 'true' as never, experimental: { typedPages: 'on' as never } },
  'invalid css entries': { css: ['~/a.css', 1 as never, { src: 'b.css' } as never] },
  'invalid strings': { appId: 123 as never, dir: { pages: ['pages'] as never, assets: 1 as never }, app: { rootTag: 1 as never } },
  'invalid namespaces': { router: 'hash' as never, imports: 1 as never, future: 'yes' as never, experimental: 'on' as never },
  'invalid vite publicDir': { vite: { publicDir: 'static' } as never },
  'unhead legacy': { unhead: { legacy: true } as never },
  'unhead legacy with compatibility version 5': { unhead: { legacy: true } as never, future: { compatibilityVersion: 5 } },
  'parse error data disabled': { experimental: { parseErrorData: false } },
  'route typed fetch': { experimental: { routeTypedFetch: true, strictRouteTypes: 'isomorphic' } },
  'strict route types without route typed fetch': { experimental: { strictRouteTypes: true } },
  'vite environment api': { experimental: { viteEnvironmentApi: true } },
  'nitro vite environment': { experimental: { nitroViteEnvironment: true } },
  'nitro major 3': { _nitroMajor: 3 },
  'nitro major 3 without auto imports': { _nitroMajor: 3, experimental: { nitroAutoImports: false } },
  'nitro major 3 with compatibility version 5': { _nitroMajor: 3, future: { compatibilityVersion: 5 } },
  'nitro legacy disabled with nitro major 3': { _nitroMajor: 3, nitroLegacy: false },
  'nitro declared by the project': { rootDir: rootDirWithNitro, workspaceDir: rootDirWithNitro },
  'nitro declared by the workspace': { rootDir: rootDirInWorkspace, workspaceDir: workspaceWithNitro },
  'nitropack server builder with nitro declared': { rootDir: rootDirWithNitro, workspaceDir: rootDirWithNitro, server: { builder: '@nuxt/nitropack-server' } },
  'nitro v3 server builder with nitro major 2': { _nitroMajor: 2, server: { builder: '@nuxt/nitro-v3-server' } },
  'generate routes': { generate: { routes: ['/a'], exclude: [/b/] } } as NuxtConfig,
  'cli flags': { _build: true, _cli: true, _generate: true, _start: true, _legacyGenerate: true, _prepare: true } as NuxtConfig,
  'unknown keys': { myModule: { option: true } } as NuxtConfig,
}
