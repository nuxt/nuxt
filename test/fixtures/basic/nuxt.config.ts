import { addBuildPlugin, addComponent, createResolver } from 'nuxt/kit'
import type { NuxtPage } from 'nuxt/schema'
import { defu } from 'defu'
import { createUnplugin } from 'unplugin'
import { withoutLeadingSlash } from 'ufo'
import { isNitropack, isNuxtPrepare, projectSuffix, withMatrix } from '../../matrix.ts'

const { resolve } = createResolver(import.meta.url)

export default withMatrix({
  ...(isNuxtPrepare ? {} : { buildDir: `.nuxt-${projectSuffix}` }),
  appId: 'nuxt-app-basic',
  extends: [
    './extends/node_modules/foo',
  ],
  // this produces an order of `~` > `~/extends/bar` > `~/extends/node_modules/foo`
  theme: './extends/bar',
  modules: [
    function (_options, nuxt) {
      // ensure setting `runtimeConfig` also sets `nitro.runtimeConfig`
      nuxt.options.runtimeConfig = defu(nuxt.options.runtimeConfig, {
        public: {
          testConfig: 123,
        },
      })
    },
    function (_options, nuxt) {
      nuxt.hook('modules:done', () => {
        // @ts-expect-error not valid nuxt option
        if (!nuxt.options.__installed_layer) {
          throw new Error('layer in layers/ directory was not auto-registered')
        }
      })
    },
    '~~/custom-modules/subpath',
    './modules/test',
    '~~/modules/example',
    function (_, nuxt) {
      // Virtual CSS modules only work with Vite, not with webpack/rspack/rsbuild
      if (typeof nuxt.options.builder === 'string' && (nuxt.options.builder.includes('webpack') || nuxt.options.builder.includes('rspack') || nuxt.options.builder.includes('rsbuild'))) { return }

      nuxt.options.css.push('virtual.css')
      nuxt.options.build.transpile.push('virtual.css')
      const plugin = createUnplugin(() => ({
        name: 'virtual',
        resolveId (id) {
          if (id === 'virtual.css') { return 'virtual.css' }
        },
        load (id) {
          if (id.includes('virtual.css')) { return ':root { --virtual: red }' }
        },
      }))
      addBuildPlugin(plugin)
    },
    function (_options, nuxt) {
      if (!nuxt.options.dev || (typeof nuxt.options.builder === 'string' && !nuxt.options.builder.includes('vite'))) { return }

      nuxt.options.css.push('virtual-nul.css')
      addBuildPlugin(createUnplugin(() => ({
        name: 'virtual-nul',
        resolveId (id) {
          if (id === 'virtual-nul.css') { return '\0/virtual-nul.css' }
        },
        loadInclude: id => id.split('?')[0] === '\0/virtual-nul.css',
        load: () => ':root { --virtual-nul: red }',
      })))
    },
    function (_options, nuxt) {
      nuxt.hook('pages:extend', (pages) => {
        pages.push({
          path: '/manual-redirect',
          redirect: '/',
        })
      })
    },
    function (_options, nuxt) {
      const routesToDuplicate = ['/with-layout', '/with-layout2']
      const stripLayout = (page: NuxtPage): NuxtPage => ({
        ...page,
        children: page.children?.map(child => stripLayout(child)),
        name: 'internal-' + page.name,
        path: withoutLeadingSlash(page.path),
        meta: {
          ...page.meta,
          layout: undefined,
          _layout: page.meta?.layout,
        },
      })
      nuxt.hook('pages:resolved', (pages) => {
        const newPages = []
        for (const page of pages) {
          if (routesToDuplicate.includes(page.path)) {
            newPages.push(stripLayout(page))
          }
        }
        const internalParent = pages.find(page => page.path === '/internal-layout')
        internalParent!.children = newPages
      })
    },
    function (_options, nuxt) {
      // to check that page metadata is preserved
      nuxt.hook('pages:resolved', (pages) => {
        const customName = pages.find(page => page.name === 'some-custom-name')
        if (!customName) { throw new Error('Page with custom name not found') }
        if (customName.path !== '/some-custom-path') { throw new Error('Page path not extracted') }

        customName.meta ||= {}
        customName.meta.someProp = true
      })
    },
    // To test falsy module values
    undefined,
  ],
  app: {
    pageTransition: true,
    layoutTransition: true,
    teleportAttrs: { id: 'nuxt-teleport' },
    teleportTag: 'span',
    head: {
      charset: 'utf-8',
      link: [undefined],
      meta: [
        { name: 'viewport', content: 'width=1024, initial-scale=1' },
        { charset: 'utf-8' },
        { name: 'description', content: 'Nuxt Fixture' },
      ],
    },
  },
  css: ['~/assets/global.css'],
  vue: {
    optionsApi: true,
    compilerOptions: {
      isCustomElement: (tag) => {
        return tag === 'custom-component'
      },
    },
  },
  router: {
    // the tests reach some pages with a trailing slash, as with the classic router
    options: { trailingSlash: 'ignore' },
  },
  appConfig: {
    fromNuxtConfig: true,
    nested: {
      val: 1,
    },
  },
  runtimeConfig: {
    public: {
      needsFallback: undefined,
    },
  },
  build: {
    transpile: [
      (ctx) => {
        if (typeof ctx.isDev !== 'boolean') { throw new TypeError('context not passed') }
        return false
      },
    ],
  },
  optimization: {
    keyedComposables: [
      {
        name: 'useCustomKeyedComposable',
        source: '~/other-composables-folder/custom-keyed-composable',
        argumentLength: 1,
      },
    ],
  },
  features: {
    inlineStyles: id => !!id,
  },
  experimental: {
    experimentalRouter: process.env.TEST_ROUTER !== 'classic',
    nitroAutoImports: true,
    runtimeBaseURL: true,
    decorators: true,
    typedPages: true,
    clientFallback: true,
    prerenderErrorPages: true,
    restoreState: true,
    clientNodeCompat: true,
    componentIslands: {
      selectiveClient: 'deep',
    },
    inlineRouteRules: true,
    prefetchPreloadTags: true,
  },
  nitro: {
    ...isNitropack
      ? {
          // Nitro v3 only
          ignore: ['api/native-fetch.ts'],
          esbuild: { options: { target: 'es2022', jsx: 'automatic', jsxImportSource: 'vue' } },
          plugins: [resolve('./nitro2/render-event.ts')],
          handlers: [
            { route: '/api/nitro2/platform-render', handler: resolve('./nitro2/platform-render.ts') },
            { route: '/api/native-fetch', handler: resolve('./nitro2/native-fetch.ts') },
          ],
        }
      : {},
    typescript: {
      tsConfig: { compilerOptions: { jsxImportSource: 'vue' } },
    },
    publicAssets: [
      {
        dir: './custom-public',
        baseURL: '/custom',
      },
      {
        dir: '~~/custom-public',
        baseURL: '/aliased',
      },
    ],
    routeRules: {
      '/route-rules/spa': { ssr: false },
      '/route-rules/spa-async-data': { ssr: false },
      '/redirect/catchall': { ssr: false },
      '/catchall/route-rules/**': { appLayout: 'custom', headers: { 'x-catchall-route-rules': 'applied' } },
      '/catchall/client-only/**': { ssr: false },
      '/catchall/cached-client-only/**': { ssr: false, swr: 60 },
      '/catchall/cached-client-only/page': { ssr: true },
      '/catchall/client-only/prerendered': { ssr: true },
      '/route-rules/middleware': { appMiddleware: 'route-rules-middleware' },
      // Decoded key must still apply to the percent-encoded path generated for the page.
      '/route-rules/测试': { appMiddleware: 'route-rules-middleware' },
      '/route-rules/constrained/:slug(cafe|tea)': { appMiddleware: 'route-rules-middleware' },
      '/route-rules/layout': { appLayout: 'custom' },
      '/spa-plugin-redirect/**': { ssr: false },
      '/no-scripts': { noScripts: true },
      '/prerender/**': { prerender: true },
      '/route-rules/redirect': { redirect: '/' },
      '/route-rules/old/**': { redirect: '/new/**' },
      '/isr': { isr: 60 },
      '/route-rules/swr-in-spa/**': { ssr: false },
      '/route-rules/swr-in-spa': { ssr: true, swr: 60 },
      '/payload-query': { cache: { swr: true, maxAge: 60, allowQuery: true } },
      '/swr': { swr: 60 },
      '/api/cached-error': { swr: 60, headers: { 'cache-control': 'public, max-age=60' } },
      '/error/not-found': { headers: { 'cache-control': 'public, max-age=60' } },
      '/api/returned-error': { headers: { 'cache-control': 'public, max-age=60' } },
      '/payload-rules/**': { swr: 60 },
      '/payload-rules/redirect': { redirect: '/' },
      '/payload-rules/proxy': { proxy: '/api/hello' },
      '/payload-rules/headers': { headers: { 'x-payload-rules': 'applied' } },
    },
    prerender: {
      routes: [
        '/random/a',
        '/random/b',
        '/random/c',
        '/prefetch/server-components',
        '/prefetch/many-hints',
        '/prefetch/many-islands',
        '/prefetch/hints/1',
        '/prefetch/hints/2',
        '/prefetch/hints/3',
        '/prefetch/hints/4',
        '/prefetch/hints/5',
        '/prefetch/hints/6',
        '/prerender/catchall/a/b',
        '/catchall/client-only/prerendered',
        '/404.html',
      ],
    },
  },
  vite: {
    $client: {
      build: {
        target: ['chrome107', 'edge107', 'firefox108', 'safari17'],
      },
    },
    logLevel: 'silent',
    build: {
      assetsInlineLimit: 100, // keep SVG as assets URL
    },
  },
  postcss: {
    plugins: {
      '~~/postcss/plugin': {},
    },
  },
  telemetry: false, // for testing telemetry types - it is auto-disabled in tests
  hooks: {
    'rsbuild:config' (config) {
      const output = config.environments?.ssr?.output
      if (output?.distPath && typeof output.distPath === 'object') {
        output.distPath.root += '-rsbuild'
        output.filename = { ...output.filename, js: () => '[name].ssr.mjs' }
      }
    },
    'webpack:config' (configs) {
      // in order to test bigint serialization we need to set target to a more modern one
      for (const config of configs) {
        const esbuildRules = config.module!.rules!.filter(
          rule => typeof rule === 'object' && rule && 'loader' in rule && rule.loader === 'esbuild-loader',
        )
        for (const rule of esbuildRules) {
          if (typeof rule === 'object' && typeof rule?.options === 'object') {
            rule.options.target = 'es2022'
          }
        }
      }
    },
    'modules:done' () {
      addComponent({
        name: 'CustomComponent',
        export: 'namedExport',
        filePath: '~/other-components-folder/named-export',
      })
    },
    'components:extend' (components) {
      for (const comp of components) {
        if (comp.pascalName === 'GlobalSync') {
          comp.global = 'sync'
        }
      }
    },
    'vite:extend' ({ config }) {
      config.plugins!.push({
        name: 'nuxt:server',
        enforce: 'pre',
        configureServer (server) {
          server.middlewares.use((req, res, next) => {
            if (req.url === '/vite-plugin-without-path') {
              res.end('vite-plugin without path')
              return
            }
            next()
          })

          server.middlewares.use((req, res, next) => {
            if (req.url === '/__nuxt-test') {
              res.end('vite-plugin with __nuxt prefix')
              return
            }
            next()
          })
        },
      })
    },
  },
})
