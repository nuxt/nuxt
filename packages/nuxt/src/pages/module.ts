import { existsSync, readdirSync, statSync } from 'node:fs'
import { addBuildPlugin, addComponent, addPlugin, addTemplate, addTypeTemplate, defineNuxtModule, ensureDependencyInstalled, findPath, getAddDependencyCommand, getLayerDirectories, isIgnored, resolvePath, resolveTypePaths, tryUseNitro } from '@nuxt/kit'
import { buildDiagnostics, getRouteRulesMatching, isGeneratedPayloadRouteRule, isWithinDir, pageDiagnostics, routeToHrefMatches } from '@nuxt/kit/internal'
import { join, relative, resolve } from 'pathe'
import { genInlineTypeImport, genObjectKey, genString, genTypeImport } from 'knitwork'
import { resolveModulePath } from 'exsolve'
import { distDir } from '../dirs.ts'
import { linkToAlias, logger } from '../utils.ts'
import picomatch from 'picomatch'
import { resolvePagesRoutes as _resolvePagesRoutes, augmentAndResolve, collectStaticPagePaths, createPagesContext, invalidatePageSymlink, normalizeRoutes, resolveRoutePaths } from './utils.ts'
import type { PagesContext } from './utils.ts'
import { genExperimentalRoutes } from './experimental/routes.ts'
import { collectRuntimeRoutes, dynamicPageMetaCache, resolvePageMetaExtractionKeys, shouldExtractSerializablePageMeta } from './page-meta-extraction.ts'
import { collectRou3PagePatterns, collectRou3PageSources, toRou3RoutePatterns } from './route-patterns.ts'
import { findRoutesModifyingRouterOptions, findUnsupportedRouterOptions, genRouterOptions, resolveRouterOptions } from './router-options.ts'
import { createInlineRouteRulesUpdater, removePagesRules } from './route-rules.ts'
import { markPagesForRouteRules } from './route-coverage.ts'
import { collectStaticPageRoutes, getAssetPathsForRoute } from './public-assets.ts'
import { setupTypedRouter } from './typed-router.ts'
import { PageMetaPlugin } from './plugins/page-meta.ts'
import { PageComponentNamePlugin } from './plugins/component-name.ts'
import { RouteInjectionPlugin } from './plugins/route-injection.ts'
import { toVirtualId } from '../core/utils/virtual.ts'
import { setTemplateDiagnosticsRouteMatcher } from '../core/template-diagnostics.ts'
import { checkPeerVersion } from '../core/peer-version.ts'
import { createScanProblems } from '../core/scan-problems.ts'
import type { ScanReporter } from '../core/scan-problems.ts'
import { getBuiltinComponentMeta } from '../components/builtin-metadata.ts'
import type { NitroInstance, NitroInstanceOptions, Nuxt, NuxtOptions, NuxtPage } from 'nuxt/schema'
import type { InlinePreset } from 'unimport'

const ufoPath = resolveModulePath('ufo', { try: true, from: import.meta.url }) ?? 'ufo'

const ROOT_CATCHALL_PATTERN_RE = /^\/\*\*(?::[\w-]+)?$/
const RELATIVE_WITH_DOT_RE = /^([^.])/

function relativeWithDot (from: string, to: string) {
  return relative(from, to).replace(RELATIVE_WITH_DOT_RE, './$1') || '.'
}

export const pagesImportPresets: InlinePreset[] = [
  { imports: ['definePageMeta'], from: '#app/composables/pages' },
  { imports: ['PageMeta'], from: '#app/composables/pages', type: true },
  { imports: ['useLink'], from: 'vue-router' },
]

/** The presets of the experimental router, whose `useLink` resolves links with its resolver. */
const experimentalPagesImportPresets: InlinePreset[] = pagesImportPresets.map(preset => preset.from === 'vue-router' ? { ...preset, from: 'vue-router/experimental' } : preset)

/** The `router.options` keys the experimental router does not support, in a file or in `nuxt.config`. */
const UNSUPPORTED_EXPERIMENTAL_ROUTER_OPTIONS = ['routes', 'strict', 'end', 'parseQuery']
const UNSUPPORTED_EXPERIMENTAL_ROUTER_CONFIG = ['sensitive', 'strict', 'end'] as const

export const routeRulesPresets: InlinePreset[] = [
  { imports: ['defineRouteRules'], from: '#app/composables/pages' },
]

function genRouteRuleExtensions (appMiddlewareType: string) {
  return ['@nuxt/schema', 'nuxt/schema'].flatMap(module => [
    `declare module '${module}' {`,
    '  interface RouteRuleConfigExtensions {',
    `    appMiddleware?: ${appMiddlewareType}`,
    '  }',
    '}',
  ])
}

export const pagesModuleDefinition = {
  meta: {
    name: 'nuxt:pages',
    configKey: 'pages',
  },
}

export default defineNuxtModule<NuxtOptions['pages']>({
  ...pagesModuleDefinition,
  setup: (options, nuxt) => setupPages(options, nuxt, false),
})

/**
 * Sets up file-based routing. With `experimental`, the route table is compiled at build time for
 * the experimental router of vue-router.
 */
export async function setupPages (_options: NuxtOptions['pages'], nuxt: Nuxt, experimental: boolean) {
  const runtimeDir = resolve(distDir, 'pages/runtime')

  // modules may still assign a boolean to `nuxt.options.pages`, or a string to its `pattern`
  const assigned: unknown = nuxt.options.pages
  const pattern: string | string[] | undefined = _options.pattern
  const options = {
    ...typeof assigned === 'boolean' && { enabled: assigned },
    ..._options,
    pattern: pattern ? [...new Set(typeof pattern === 'string' ? [pattern] : pattern)] : [`**/*{${nuxt.options.extensions.join(',')}}`],
  }

  const builtInRouterOptions = await findPath(resolve(runtimeDir, 'router.options')) || resolve(runtimeDir, 'router.options')

  if (experimental) {
    // the experimental router has no `addRoute()`, so the route table is fixed
    nuxt.options.experimental.staticRoutes = true
  }

  const updateInlineRouteRules = nuxt.options.experimental.inlineRouteRules ? createInlineRouteRulesUpdater(nuxt) : undefined

  const pagesDirs = getLayerDirectories(nuxt).map(dirs => dirs.appPages)

  // Persistent route tree for incremental dev-mode updates
  const pagesCtx: PagesContext | undefined = nuxt.options.dev
    ? createPagesContext({
        roots: pagesDirs,
        shouldUseServerComponents: !!nuxt.options.experimental.componentIslands,
      })
    : undefined

  const isPagePattern = picomatch(options.pattern)

  /*
     * Page paths as derived by unrouting, captured (keyed by the live page object) before a
     * `definePageMeta` path override replaces them. Typed-pages DTS generation falls back to
     * this path to nest a page whose override is detached from its file parent. Every rebuild
     * emits fresh page objects, so stale entries are garbage-collected with the objects keying
     * them.
     */
  const originalPagePaths = new WeakMap<NuxtPage, string>()

  const handleRouteRules = async (pages: NuxtPage[]) => {
    if (updateInlineRouteRules) {
      await updateInlineRouteRules(pages)
    } else {
      removePagesRules(pages)
    }
    return pages
  }

  const problems = createScanProblems(nuxt, 'nuxt:pages', 'Pages')
  const scanPages = async (resolvePages: (report: ScanReporter) => Promise<NuxtPage[]>) => {
    const scan = problems.scan()
    const pages = await resolvePages(scan.report)
    scan.done()
    return handleRouteRules(pages)
  }

  const resolvePagesRoutes = () => scanPages(report => _resolvePagesRoutes(options.pattern, nuxt, pagesCtx, originalPagePaths, report))

  nuxt.options.alias['#vue-router'] = 'vue-router'
  nuxt.hook('prepare:types', async ({ tsConfig }) => {
    // `vue-router` is an optional peer, so there may be no path to substitute
    const routerPath = (await resolveTypePaths(['vue-router'], nuxt.options.modulesDir))[0]?.[1]
    if (!routerPath) {
      return
    }

    tsConfig.compilerOptions ||= {}
    tsConfig.compilerOptions.paths ||= {}
    tsConfig.compilerOptions.paths['#vue-router'] = [routerPath]
    delete tsConfig.compilerOptions.paths['#vue-router/*']
  })

  // Disable module (and use universal router) if pages dir do not exists or user has disabled it
  const isNonEmptyDir = (dir: string) => existsSync(dir) && readdirSync(dir).length
  const userPreference = options.enabled
  const isPagesEnabled = async () => {
    if (typeof userPreference === 'boolean') {
      return userPreference
    }
    const routerOptionsFiles = await resolveRouterOptions(nuxt, builtInRouterOptions)
    if (routerOptionsFiles.some(p => !p.optional) || pagesDirs.some(dir => isNonEmptyDir(dir))) {
      return true
    }

    const pages = await resolvePagesRoutes()
    if (pages.length) {
      if (nuxt.apps.default) {
        nuxt.apps.default.pages = pages
      }
      return true
    }

    return false
  }
  options.enabled = await isPagesEnabled()
  let routerReady = false
  if (options.enabled) {
    await ensureDependencyInstalled('vue-router', { rootDir: nuxt.options.rootDir, searchPaths: [], dev: false })
    const router = await checkPeerVersion(nuxt, 'vue-router')
    routerReady = router.compatible
    // preparing warns through `NUXT_B5010`/`NUXT_B1023` and carries on without the router, so
    // that a `postinstall` on a fresh clone still succeeds
    if (!routerReady && !nuxt.options._prepare) {
      throw buildDiagnostics.NUXT_B1038({
        ...router,
        installCommand: await getAddDependencyCommand('vue-router', nuxt.options.rootDir, { dev: false }),
      }, { method: 'error' })
    }
  }
  if (options.enabled && experimental) {
    // `sensitive` has a default, so only the configs tell whether it was set
    const configs = [(nuxt.options._loadOptions as { overrides?: NuxtConfig } | undefined)?.overrides, ...nuxt.options._layers.map(layer => layer.config)]
    const configKeys = UNSUPPORTED_EXPERIMENTAL_ROUTER_CONFIG.filter(key => configs.some(config => config?.router?.options?.[key] !== undefined))
    if (configKeys.length) {
      throw pageDiagnostics.NUXT_B4041({ source: 'router.options in nuxt.config', keys: configKeys }, { method: 'error' })
    }
    const unsupported = await findUnsupportedRouterOptions(nuxt, builtInRouterOptions, UNSUPPORTED_EXPERIMENTAL_ROUTER_OPTIONS)
    if (unsupported) {
      throw pageDiagnostics.NUXT_B4041({ source: linkToAlias(unsupported.file, nuxt), keys: unsupported.keys }, { method: 'error' })
    }
    if ((nuxt.options.experimental.defaults.nuxtLink as { trailingSlash?: unknown }).trailingSlash) {
      pageDiagnostics.NUXT_B4039()
    }
  }
  nuxt.options.pages = options
  // For backwards compatibility with `@nuxtjs/i18n` and other modules that serialize `nuxt.options.pages` directly
  // TODO: remove in a future major
  Object.defineProperty(nuxt.options.pages, 'toString', {
    enumerable: false,
    get: () => () => options.enabled,
  })

  if (nuxt.options.dev && options.enabled) {
    // Add plugin to check if pages are enabled without NuxtPage being instantiated
    addPlugin({ src: resolve(runtimeDir, 'plugins/check-if-page-unused'), _skipTypes: true })
  }

  const hasServerPage = (pages?: NuxtPage[], predicate?: (page: NuxtPage) => boolean): boolean => {
    return Boolean(pages?.some(p => (p.mode === 'server' && (!predicate || predicate(p))) || hasServerPage(p.children, predicate)))
  }

  nuxt.hook('app:templates', (app) => {
    if (!nuxt.options.ssr && hasServerPage(app.pages)) {
      pageDiagnostics.NUXT_B4008()
    }
  })

  // Restart Nuxt when pages dir is added or removed
  const restartPaths = nuxt.options._layers.flatMap((layer) => {
    const pagesDir = (layer.config.rootDir === nuxt.options.rootDir ? nuxt.options.dir : layer.config.dir)?.pages || 'pages'
    return [
      resolve(layer.config.srcDir || layer.cwd, layer.config.dir?.app || 'app', 'router.options.ts'),
      resolve(layer.config.srcDir || layer.cwd, pagesDir),
    ]
  })

  nuxt.hooks.hook('builder:watch', async (event, relativePath) => {
    const path = resolve(nuxt.options.srcDir, relativePath)
    if (restartPaths.some(p => isWithinDir(path, p))) {
      const newSetting = await isPagesEnabled()
      if (options.enabled !== newSetting) {
        logger.info('Pages', newSetting ? 'enabled' : 'disabled')
        return nuxt.callHook('restart')
      }
    }
  })

  const componentTypeHelpersPath = resolveModulePath('vue-component-type-helpers', { from: import.meta.url, try: true })

  // layouts can be used without pages (e.g. `<NuxtLayout>`), so always generate their types
  addTypeTemplate({
    filename: 'types/layouts.d.ts',
    dependsOn: [],
    getContents: ({ app, nuxt }) => {
      // a path relative to the generated declaration keeps `buildDir` portable between machines
      const componentTypeHelpers = componentTypeHelpersPath
        ? relativeWithDot(join(nuxt.options.buildDir, 'types'), componentTypeHelpersPath)
        : 'vue-component-type-helpers'

      return [
        genTypeImport('vue', ['ComputedRef', 'MaybeRef']),
        genTypeImport(componentTypeHelpers, ['ComponentProps']),
        '',
        'declare module \'nuxt/app\' {',
        '  interface NuxtLayouts {',
        ...Object.values(app.layouts).map(layout => `    ${genObjectKey(layout.name)}: ComponentProps<${genInlineTypeImport(layout.file)}>`),
        '  }',
        '  export type LayoutKey = keyof NuxtLayouts extends never ? string : keyof NuxtLayouts',
        '  interface PageMeta {',
        '    layout?: MaybeRef<LayoutKey | false> | ComputedRef<LayoutKey | false> | {',
        '      [K in LayoutKey]: {',
        '        name?: MaybeRef<K | false> | ComputedRef<K | false>',
        '        props?: NuxtLayouts[K]',
        '      }',
        '    }[LayoutKey]',
        '  }',
        '}',
      ].join('\n')
    },
  })

  if (!options.enabled) {
    addPlugin(resolve(distDir, 'app/plugins/router'))
    addTemplate({
      filename: 'pages.mjs',
      dependsOn: [],
      getContents: () => [
        'export { useRoute } from \'#app/composables/router\'',
        `export { parseQuery, stringifyQuery } from ${JSON.stringify(ufoPath)}`,
        'export const START_LOCATION = Symbol(\'router:start-location\')',
      ].join('\n'),
    })
    // used by `<NuxtLink>`
    addTemplate({
      filename: 'router.options.mjs',
      dependsOn: [],
      getContents: () => 'export const hashMode = false\nexport default {}',
    })
    addTypeTemplate({
      filename: 'types/middleware.d.ts',
      dependsOn: [],
      getContents: () => [...genRouteRuleExtensions('string | string[] | Record<string, boolean>'), 'export {}'].join('\n'),
    }, { nuxt: true, nitro: true, node: true })
    addComponent({
      name: 'NuxtPage',
      priority: 10, // built-in that we do not expect the user to override
      filePath: resolve(distDir, 'pages/runtime/page-placeholder'),
      meta: getBuiltinComponentMeta('NuxtPage'),
    })
    // Prerender index if pages integration is not enabled
    nuxt.hook('nitro:init', (nitro) => {
      if (nuxt.options.dev || !nuxt.options.ssr || !nitro.options.static || !nitro.options.prerender.crawlLinks) { return }

      nitro.options.prerender.routes ||= []
      nitro.options.prerender.routes.push('/')
    })
    return
  }

  const typedRouterReady = nuxt.options.experimental.typedPages && routerReady && await setupTypedRouter(nuxt, { resolvePages: resolvePagesRoutes, originalPagePaths })

  // Add $router types and vue-router volar plugins
  if (routerReady) {
    nuxt.hook('prepare:types', ({ references, tsConfig }) => {
      references.push({ types: typedRouterReady ? 'vue-router/auto-routes' : 'vue-router' })

      tsConfig.vueCompilerOptions ||= {}
      tsConfig.vueCompilerOptions.plugins ||= []

      // Always add <route> block support
      tsConfig.vueCompilerOptions.plugins.push('vue-router/volar/sfc-route-blocks')

      // Add typed useRoute() when typedPages is enabled
      if (typedRouterReady) {
        tsConfig.vueCompilerOptions.plugins.push({
          name: 'vue-router/volar/sfc-typed-router',
          options: { rootDir: nuxt.options.rootDir },
        })
      }
    })
  }

  // Add vue-router route guard imports
  nuxt.hook('imports:sources', (sources) => {
    const routerImports = sources.find(s => typeof s === 'object' && 'from' in s && s.from === '#app/composables/router' && s.imports.includes('onBeforeRouteLeave')) as InlinePreset | undefined
    if (routerImports) {
      routerImports.from = 'vue-router'
    }
  })

  // Regenerate templates when adding or removing pages
  const updateTemplatePaths = getLayerDirectories(nuxt)
    .flatMap(dirs => [
      dirs.appPages,
      dirs.appLayouts,
      dirs.appMiddleware,
    ])

  function isPage (file: string, pages = nuxt.apps.default?.pages): boolean {
    if (!pages) { return false }
    return pages.some(page => page.file === file || (page.children && isPage(file, page.children)))
  }

  nuxt.hooks.hookOnce('app:templates', async (app) => {
    app.pages ||= await resolvePagesRoutes()
  })

  nuxt.hook('builder:watch', async (event, relativePath) => {
    const path = resolve(nuxt.options.srcDir, relativePath)
    if (event === 'change') { invalidatePageSymlink(nuxt, path) }
    const shouldAlwaysRegenerate = nuxt.options.experimental.scanPageMeta && isPage(path)

    if (event === 'change' && !shouldAlwaysRegenerate) { return }

    // Attempt incremental tree update for page file add/unlink/change in dev mode
    const layerIndex = pagesDirs.findIndex(dir => isWithinDir(path, dir))

    if (pagesCtx && layerIndex !== -1) {
      try {
        if (event === 'add') {
          const relativeToDir = relative(pagesDirs[layerIndex]!, path)
          if (!isPagePattern(relativeToDir) || isIgnored(path)) { return }
          pagesCtx.addFile(path, layerIndex)
        } else if (event === 'unlink') {
          if (!pagesCtx.removeFile(path)) { return }
        }
        nuxt.apps.default!.pages = await scanPages(report => augmentAndResolve(pagesCtx.emit(report), pagesCtx.trackedFiles, nuxt, originalPagePaths, report))
      } catch (err) {
        // Fallback: full rebuild on unexpected tree error
        pageDiagnostics.NUXT_B4012({ event, path, cause: err })
        nuxt.apps.default!.pages = await resolvePagesRoutes()
      }
    } else if (shouldAlwaysRegenerate || updateTemplatePaths.some(dir => isWithinDir(path, dir))) {
      // Full rebuild: page outside the pages dirs, layout/middleware change, or no pagesCtx
      nuxt.apps.default!.pages = await resolvePagesRoutes()
    }
  })

  nuxt.hook('app:resolve', (app) => {
    // Add default layout for pages
    if (app.mainComponent === resolve(nuxt.options.appDir, 'components/welcome.vue')) {
      app.mainComponent = resolve(runtimeDir, 'app.vue')
    }
    app.middleware.unshift({
      name: 'validate',
      path: resolve(runtimeDir, 'validate'),
      global: true,
    })

    const nitro = tryUseNitro()
    if (nitro && (nitro.options.prerender.crawlLinks || getRouteRulesMatching(nuxt).resolveServerRoutes(nitro)?.some(r => r.data.prerender))) {
      app.plugins.push({
        src: resolve(runtimeDir, experimental ? 'experimental/plugins/prerender.server' : 'plugins/prerender.server'),
        mode: 'server',
      })
    }
  })

  // Record all pages for use in prerendering
  let prerenderRoutes = new Set<string>()

  nuxt.hook('pages:resolved', (pages) => {
    if (nuxt.options.dev) { return }

    prerenderRoutes = collectStaticPagePaths(pages)
  })

  const warnedConflicts = new Set<string>()
  let publicAssets: NitroInstanceOptions['publicAssets'] = []
  let nitroForRouteCoverage: NitroInstance | undefined
  nuxt.hook('nitro:init', (nitro) => {
    nitroForRouteCoverage = nitro
    const clientBuildDir = resolve(nuxt.options.buildDir, 'dist/client')
    publicAssets = nitro.options.publicAssets.filter((asset) => {
      const dir = resolve(asset.dir)
      return !isWithinDir(dir, clientBuildDir)
    })
  })

  // Public directories can be large, so check only paths matching known routes.
  nuxt.hook('nitro:build:before', () => {
    for (const [route, page] of collectStaticPageRoutes(nuxt.apps.default?.pages || [])) {
      for (const asset of publicAssets) {
        for (const path of getAssetPathsForRoute(route, asset.baseURL) || []) {
          const file = resolve(asset.dir, path)
          try {
            if (!statSync(file, { throwIfNoEntry: false })?.isFile()) { continue }
          } catch {
            continue
          }

          const key = `${file}:${route}`
          if (warnedConflicts.has(key)) { continue }
          warnedConflicts.add(key)

          pageDiagnostics.NUXT_B4015({
            asset: linkToAlias(file, nuxt),
            route,
            page: page && linkToAlias(page, nuxt),
          })
        }
      }
    }
  })

  // Expose the URLPattern of every page route so pages served without scripts
  // can scope their speculation rules to same-origin *page* navigations, which
  // are safe to GET, instead of a blanket rule that could prefetch/prerender
  // non-idempotent server routes (`~/server/routes/*`). A catch-all page
  // (`[...slug]`) widens this back to every path. These stay named
  // (`/products/:id`) rather than using the collapsed early-404 patterns.
  nuxt.hook('nitro:build:before', (nitro) => {
    const urlPatterns = new Set<string>()
    for (const route of toRou3RoutePatterns(nuxt.apps.default?.pages || [], { skipCollapsed: true })) {
      urlPatterns.add(routeToHrefMatches(route))
    }
    ;(nitro.options as { _noScriptsPagePatterns?: string[] })._noScriptsPagePatterns = [...urlPatterns]
  })

  // The rou3 patterns the renderer compiles into an early-404 matcher for
  // paths that cannot match any page, before loading the app.
  nuxt.hook('nitro:build:before', async (nitro) => {
    if (!nuxt.options.experimental.early404 || nuxt.options.dev || nuxt.options.router.options.hashMode) { return }
    // without `scanPageMeta`, the router reads `path` and `alias` from the page metadata at runtime
    if (!nuxt.options.experimental.scanPageMeta) { return }

    const pages = nuxt.apps.default?.pages || []
    const blockedRoutes = new Set(collectRuntimeRoutes(pages, dynamicPageMetaCache(nuxt)))
    const patterns = collectRou3PagePatterns(pages, ['/'], route => blockedRoutes.add(route))
    if (!patterns || blockedRoutes.size) {
      pageDiagnostics.NUXT_B4018({ paths: [...blockedRoutes] })
      return
    }

    if (patterns.some(pattern => ROOT_CATCHALL_PATTERN_RE.test(pattern))) {
      pageDiagnostics.NUXT_B4019({})
      return
    }

    const routesModifyingRouterOptions = await findRoutesModifyingRouterOptions(nuxt, builtInRouterOptions)
    if (routesModifyingRouterOptions) {
      pageDiagnostics.NUXT_B4020({ file: linkToAlias(routesModifyingRouterOptions.path, nuxt) })
      return
    }
    if (await findRoutesModifyingRouterOptions(nuxt, builtInRouterOptions, ['hashMode', 'history'])) { return }

    // Patterns and lookups are always case-folded: with `sensitive` routing this can
    // only let a request through to the app (which still 404s), never wrongly 404 it.
    const matching = getRouteRulesMatching(nuxt)
    ;(nitro.options as { _early404PagePatterns?: string[] })._early404PagePatterns
      = [...new Set(patterns.map(pattern => matching.normalizeRouteRulePath(pattern, true)))]
  })

  // The page sources the renderer preloads for client-only (`ssr: false`) responses
  nuxt.hook('nitro:build:before', async (nitro) => {
    // lookups ignore trailing slashes, which `strict` routing does not
    // (with the experimental router, a wrong slash only preloads sources the client does not use)
    const { hashMode, caseSensitive, strict } = nuxt.options.router.options
    if (nuxt.options.dev || hashMode || (!experimental && strict) || !nuxt.apps.default?.pages?.length) { return }
    if (await findRoutesModifyingRouterOptions(nuxt, builtInRouterOptions, ['hashMode', 'history'])) { return }

    const pageSources = collectRou3PageSources(nuxt.apps.default.pages, nuxt.options.srcDir)
    if (!pageSources) { return }
    // ambiguous patterns stay in the matcher, without sources, so no broader pattern matches their paths
    const sources: Record<string, string[]> = {}
    const matching = getRouteRulesMatching(nuxt)
    for (const [pattern, files] of pageSources) {
      const key = matching.normalizeRouteRulePath(pattern, !caseSensitive)
      sources[key] = files && !(key in sources) ? files : []
    }
    ;(nitro.options as { _spaPageSources?: Record<string, string[]> })._spaPageSources = sources
  })

  if (nuxt.options.experimental.templateDiagnostics) {
    nuxt.hook('app:templatesGenerated', async (app) => {
      setTemplateDiagnosticsRouteMatcher(nuxt, await resolveLinkRouteMatcher(app.pages))
    })
  }

  /** Matches the paths a `<NuxtLink>` can navigate to: page routes and redirecting route rules. */
  async function resolveLinkRouteMatcher (pages?: NuxtPage[]): Promise<((path: string) => boolean) | undefined> {
    const patterns = pages && collectRou3PagePatterns(pages)
    if (!patterns || await findRoutesModifyingRouterOptions(nuxt, builtInRouterOptions)) { return }
    const matching = getRouteRulesMatching(nuxt)
    for (const route of matching.resolveRoutes(nuxt)) {
      if (route.data.redirect) {
        patterns.push(matching.parseRoute(route).path)
      }
    }
    return matching.createPatternMatcher(patterns, !nuxt.options.router.options.caseSensitive)
  }

  nuxt.hook('nitro:build:before', (nitro) => {
    if (nuxt.options.dev || nuxt.options.router.options.hashMode) { return }

    nitro.options.ssrRoutes = [
      ...nitro.options.ssrRoutes || [],
      ...toRou3RoutePatterns(nuxt.apps.default?.pages || []),
    ]

    nitro.options.prerender.routes ||= []

    // Inject page patterns that explicitly match `prerender: true` route rule
    const matching = getRouteRulesMatching(nuxt)
    const routeRulesRoutes = nitro.options.static ? undefined : matching.resolveServerRoutes(nitro)
    if (routeRulesRoutes) {
      // Normalise keys and lookups the same way as the compiled `#build/route-rules.mjs`
      // matcher: decode percent-encoding (page routes are encoded, rule keys usually are
      // not), then case-fold unless routing is `sensitive`.
      const caseSensitiveRouteRules = !!nuxt.options.router.options.caseSensitive
      const ruleMatcher = matching.createRouter(routeRulesRoutes, !caseSensitiveRouteRules)
      for (const route of prerenderRoutes) {
        const rules = matching.resolveRouteRules(ruleMatcher, route, !caseSensitiveRouteRules)
        if (rules.prerender) {
          nitro.options.prerender.routes.push(route)
        }
      }
    }

    if (!nitro.options.static || !nitro.options.prerender.crawlLinks) { return }

    // Only hint the first route when `ssr: true` and no routes are provided
    // as the rest will be injected at runtime when this is prerendered
    if (nuxt.options.ssr) {
      const [firstPage] = [...prerenderRoutes].sort()
      nitro.options.prerender.routes.push(firstPage || '/')
      return
    }

    // Prerender all non-dynamic page routes when generating `ssr: false` app
    for (const route of nitro.options.prerender.routes || []) {
      prerenderRoutes.add(route)
    }
    nitro.options.prerender.routes = Array.from(prerenderRoutes)
  })

  nuxt.hook('imports:sources', (sources) => {
    sources.push(...experimental ? experimentalPagesImportPresets : pagesImportPresets)
    if (nuxt.options.experimental.inlineRouteRules) {
      sources.push(...routeRulesPresets)
    }
  })

  const componentStubPath = await resolvePath(resolve(runtimeDir, 'component-stub'))
  if (nuxt.options.test && nuxt.options.dev) {
    // add component testing route so 404 won't be triggered
    nuxt.hook('pages:extend', (routes) => {
      routes.push({
        _sync: true,
        path: '/__nuxt_component_test__/:pathMatch(.*)',
        file: componentStubPath,
      })
    })
  }

  // Add all redirect paths as valid routes to router; we will handle these in a client-side middleware.
  nuxt.hook('pages:extend', (routes) => {
    let resolvedRoutes: string[]
    const matching = getRouteRulesMatching(nuxt)
    for (const route of matching.resolvePageRoutes(matching.resolveRoutes(nuxt))) {
      if (!route.data.redirect || isGeneratedPayloadRouteRule(route, nuxt.options._payloadRouteRuleKeys)) { continue }
      resolvedRoutes ||= routes.flatMap(route => resolveRoutePaths(route))
      // skip if there's already a route matching this path
      if (resolvedRoutes.includes(route.route)) { continue }
      routes.push({
        _sync: true,
        path: route.route.replace(/\/[^/]*\*\*/, '/:pathMatch(.*)'),
        file: componentStubPath,
      })
    }
  })

  // Extract macros from pages
  const extractedKeys = [...resolvePageMetaExtractionKeys(nuxt.options.experimental.extraPageMetaExtractionKeys)]

  nuxt.hook('modules:done', () => {
    addBuildPlugin(PageMetaPlugin({
      dev: nuxt.options.dev,
      isPage,
      routesId: toVirtualId(resolve(nuxt.options.buildDir, 'routes.mjs'), nuxt),
      extractedKeys: nuxt.options.experimental.scanPageMeta ? extractedKeys : [],
      extractSerializable: shouldExtractSerializablePageMeta(nuxt),
      nuxt,
    }))
    if (nuxt.options.experimental.normalizePageNames) {
      addBuildPlugin(PageComponentNamePlugin({ nuxt }))
    }
  })

  // Add prefetching support for middleware & layouts
  addPlugin(resolve(runtimeDir, 'plugins/prefetch.client'))

  // Add build plugin to ensure template $route is kept in sync with `<NuxtPage>`
  if (nuxt.options.experimental.templateRouteInjection) {
    addBuildPlugin(RouteInjectionPlugin(nuxt), { server: false })
  }

  addPlugin(resolve(runtimeDir, experimental ? 'experimental/plugins/router' : 'plugins/router'))

  const getSources = (pages: NuxtPage[]): string[] => pages
    .filter(p => Boolean(p.file))
    .flatMap(p =>
      [relative(nuxt.options.srcDir, p.file as string), ...(p.children?.length ? getSources(p.children) : [])],
    )

  // Do not prefetch page chunks
  nuxt.hook('build:manifest', (manifest) => {
    if (nuxt.options.dev) { return }
    const sourceFiles = nuxt.apps.default?.pages?.length ? getSources(nuxt.apps.default.pages) : []

    for (const [key, chunk] of Object.entries(manifest)) {
      if (chunk.src && Object.values(nuxt.apps).some(app => hasServerPage(app.pages, page => page.file === join(nuxt.options.srcDir, chunk.src!)))) {
        delete manifest[key]
        continue
      }
      if (chunk.isEntry) {
        chunk.dynamicImports =
          chunk.dynamicImports?.filter(i => !sourceFiles.includes(i))
      }
    }
  })

  const resolveRuntimePath = async (path: string) => await findPath(path) ?? path
  const serverComponentRuntime = await resolveRuntimePath(join(distDir, 'components/runtime/server-component'))
  const clientComponentRuntime = await resolveRuntimePath(join(distDir, 'components/runtime/client-component'))
  // the experimental router caches lazy components on its shared records
  const routeComponentRuntime = nuxt.options.dev || experimental ? undefined : await resolveRuntimePath(join(runtimeDir, 'utils'))
  const matchersModule = await resolveRuntimePath(join(runtimeDir, 'experimental/matchers'))
  const reportedRuntimePaths = new Set<string>()

  addTemplate({
    filename: 'routes.mjs',
    // route metadata is extracted from page sources only when `scanPageMeta` is enabled
    dependsOn: nuxt.options.experimental.scanPageMeta ? ['pages'] : [],
    getContents ({ app }) {
      const normalizeOptions = {
        restrictedPages: app.pages && markPagesForRouteRules(nuxt, app.pages, nitroForRouteCoverage),
        serverComponentRuntime,
        clientComponentRuntime,
        routeComponentRuntime,
        overrideMeta: !!nuxt.options.experimental.scanPageMeta,
      }
      if (experimental) {
        return genExperimentalRoutes(app.pages || [], new Set(), {
          ...normalizeOptions,
          caseSensitive: !!nuxt.options.router.options.caseSensitive,
          trailingSlash: nuxt.options.router.options.trailingSlash!,
          matchersModule,
          onRuntimePath (page, keys) {
            const file = linkToAlias(page.file!, nuxt)
            const id = `${file}:${keys}`
            if (reportedRuntimePaths.has(id)) { return }
            reportedRuntimePaths.add(id)
            pageDiagnostics.NUXT_B4042({ file, keys })
          },
        })
      }
      if (!app.pages) { return ROUTES_HMR_CODE + 'export default []' }
      const { routes, imports } = normalizeRoutes(app.pages, new Set(), normalizeOptions)
      return ROUTES_HMR_CODE + [...imports, `export default ${routes}`].join('\n')
    },
  })

  // Add vue-router import for `<NuxtLayout>` integration
  addTemplate({
    filename: 'pages.mjs',
    dependsOn: [],
    getContents: () => [
      'import routerOptions from \'#build/router.options.mjs\'',
      'import { parseQuery as _parseQuery, stringifyQuery as _stringifyQuery } from \'vue-router\'',
      'export { START_LOCATION, useRoute } from \'vue-router\'',
      'export const parseQuery = search => (routerOptions.parseQuery || _parseQuery)(search[0] === \'?\' ? search.slice(1) : search)',
      'export const stringifyQuery = query => (routerOptions.stringifyQuery || _stringifyQuery)(query)',
    ].join('\n'),
  })

  nuxt.options.vite.resolve.dedupe ||= []
  nuxt.options.vite.resolve.dedupe.push('vue-router')

  addTemplate({
    filename: 'router.options.mjs',
    dependsOn: [],
    getContents: ({ nuxt }) => genRouterOptions(nuxt, builtInRouterOptions),
  })

  const genMiddlewareKey = (app: { middleware: Array<{ name: string, global?: boolean }> }) =>
    `export type MiddlewareKey = ${app.middleware.filter(mw => !mw.global).map(mw => genString(mw.name)).join(' | ') || 'never'}`

  addTypeTemplate({
    filename: 'types/middleware.d.ts',
    dependsOn: [],
    getContents: ({ app }) => [
      'import type { NavigationGuard } from \'vue-router\'',
      genMiddlewareKey(app),
      'declare module \'nuxt/app\' {',
      '  interface PageMeta {',
      '    middleware?: MiddlewareKey | NavigationGuard | Array<MiddlewareKey | NavigationGuard>',
      '  }',
      '}',
    ].join('\n'),
  })

  addTypeTemplate({
    filename: 'types/nitro-middleware.d.ts',
    dependsOn: [],
    getContents: ({ app }) => [
      genMiddlewareKey(app),
      ...genRouteRuleExtensions('MiddlewareKey | MiddlewareKey[] | Record<MiddlewareKey, boolean>'),
    ].join('\n'),
  }, { nuxt: true, nitro: true, node: true })

  // `router.addRoute()` would bypass the build-time route patterns used for early
  // 404 responses, so remove it from the router type. `removeRoute` stays: it only
  // narrows the real route set, which is the safe direction for the matcher.
  const removedRouterMethods = nuxt.options.experimental.staticRoutes
    ? ['addRoute', 'removeRoute', 'clearRoutes']
    : nuxt.options.experimental.early404 ? ['addRoute'] : []
  if (removedRouterMethods.length) {
    addTypeTemplate({
      filename: 'types/router-methods.d.ts',
      dependsOn: [],
      getContents: () => [
        'declare module \'nuxt/app\' {',
        '  interface RemovedRouterMethods {',
        ...removedRouterMethods.map(method => `    ${method}: true`),
        '  }',
        '}',
        'export {}',
      ].join('\n'),
    })
  }

  if (experimental) {
    addTypeTemplate({
      filename: 'types/experimental-router.d.ts',
      dependsOn: [],
      getContents: () => 'declare module \'nuxt/app\' {\n  interface NuxtRouterTypes {\n    experimental: true\n  }\n}\nexport {}',
    })
  }

  if (nuxt.options.experimental.viewTransition) {
    addTypeTemplate({
      filename: 'types/view-transitions.d.ts',
      dependsOn: [],
      getContents: () => [
        'import type { ViewTransitionPageOptions } from \'../types/config\'',
        'declare module \'nuxt/app\' {',
        '  interface PageMeta {',
        '    viewTransition?: ViewTransitionPageOptions[\'enabled\'] | ViewTransitionPageOptions',
        '  }',
        '}',
        'export {}',
      ].join('\n'),
    })
  }

  addComponent({
    name: 'NuxtPage',
    priority: 10, // built-in that we do not expect the user to override
    filePath: resolve(distDir, 'pages/runtime/page'),
    meta: getBuiltinComponentMeta('NuxtPage'),
  })
}

const ROUTES_HMR_CODE = /* js */`
if (import.meta.hot) {
  import.meta.hot.accept((mod) => {
    const router = import.meta.hot.data.router
    const generateRoutes = import.meta.hot.data.generateRoutes
    if (!router || !generateRoutes) {
      import.meta.hot.invalidate('[nuxt] Cannot replace routes because there is no active router. Reloading.')
      return
    }
    const addedRoutes = router.getRoutes().filter(r => !r._initial)
    router.clearRoutes()
    const routes = generateRoutes(mod.default || mod)
    function addRoutes (routes) {
      for (const route of routes) {
        router.addRoute(route)
      }
      for (const route of router.getRoutes()) {
        route._initial = true
      }
      for (const route of addedRoutes) {
        router.addRoute(route)
      }
      router.isReady().then(() => {
        // Resolve the current path against the new routes to get updated meta
        const newRoute = router.resolve(router.currentRoute.value.fullPath)
        // Clear old meta values and assign new ones
        for (const key of Object.keys(router.currentRoute.value.meta)) {
          delete router.currentRoute.value.meta[key]
        }
        Object.assign(router.currentRoute.value.meta, newRoute.meta)
      })
    }
    if (routes && 'then' in routes) {
      routes.then(addRoutes)
    } else {
      addRoutes(routes)
    }
  })
}

export function handleHotUpdate(_router, _generateRoutes) {
  if (import.meta.hot) {
    import.meta.hot.data ||= {}
    import.meta.hot.data.router = _router
    import.meta.hot.data.generateRoutes = _generateRoutes
    for (const route of _router.getRoutes()) {
      route._initial = true
    }
  }
}
`
