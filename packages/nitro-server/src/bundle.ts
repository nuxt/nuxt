import process from 'node:process'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { existsSync, promises as fsp, statSync } from 'node:fs'
import { cpus } from 'node:os'
import { mkdir, readFile, writeFile } from 'node:fs/promises'
import { randomBytes, randomUUID } from 'node:crypto'
import type { Nuxt, NuxtBuildOutputs, NuxtOptions, NuxtPage, ServerApi, ServerImportsOptions, ServerRouteSegment } from '@nuxt/schema'
import { dirname, join, normalize, relative, resolve } from 'pathe'
import { joinURL, withTrailingSlash, withoutTrailingSlash } from 'ufo'
import nuxtPkg from 'nuxt/package.json' with { type: 'json' }
import { createNitro } from 'nitro/builder'
import type { Nitro, NitroConfig, NormalizedRouteRules } from 'nitro/types'
import { addPlugin, addTemplate, addTypeTemplate, addVitePlugin, ensureDependencyInstalled, getAddDependencyCommand, getDirectory, getLayerDirectories, isNuxtMajorVersion, packageName, resolveAlias, resolveIgnorePatterns, resolveNuxtModule, resolveTypePaths } from '@nuxt/kit'
import { MAY_CONTAIN_DECORATOR_RE, assertSupportedRouteRuleKey, buildDiagnostics, bundlerDiagnostics, createNormalizedRouteRulesRouter, encodeRoutePath, foldRouteCase, getServerRuntime, hasDecoratorSyntax, isWithinDir, mergeMethodRouteRulesRoutes, normalizeAppMiddlewareRules, normalizeRouteRuleLookupPath, reportNitroPrerender, resolveAllowedHosts, resolveNitroDeployCommand, resolveSpaLoadingTemplate, resolveSpaLoadingTemplatePath, routeToHrefMatches, setServerBuild, toDevAllowedHosts, wrapNitroVirtualTemplates } from '@nuxt/kit/internal'
import { createNitroCompat } from '@nuxt/nitro-compat'
import escapeRE from 'escape-string-regexp'
import { defu } from 'defu'
import { isWindows } from 'std-env'
import { ImpoundPlugin } from 'impound'
import { resolveModulePath } from 'exsolve'
import { runtimeDir as nitroRuntimeDir, runtimeDependencies } from 'nitro/meta'

import nitroBuilder from '../package.json' with { type: 'json' }
import { NON_JS_FILE_RE, PATHS_SPECIFIER, distDir, getLayerNodeModulesExcludePattern, getServerReplacements, getSsrResolveConditions, nitroImplicitDependencies, relativeWithDot, sortAliasesByPrecedence, timePluginHooks, toArray, toFsDriverIgnorePatterns, toModulePackageDir, toTranspileNoExternal, usesNitroViteEnvironment, withoutServerDirDeny, withoutWasmConditions } from './utils.ts'
import { setupAppManifest, setupPayloadRouteRules } from './app-manifest.ts'
import { failOnPrerenderErrors } from './prerender.ts'
import { canReuseSsrBuild, getNitroBuildCacheKey, setupNitroViteEnvironment } from './vite.ts'
import { addRoute as addRou3Route, createRouter as createRou3Router, findAllRoutes, routeNodeKeys, routeToRegExp } from 'rou3'
import { compileRouterToString } from 'rou3/compiler'
// TODO: figure out a good way to share this
import { createImportProtectionPatterns } from '../../nuxt/src/core/plugins/import-protection.ts'
import { nitroSchemaTemplate, nuxt4HostTypeTemplate } from './templates.ts'
import { createServerAutoImports, resolveNestedServerUtilsDirs, resolveServerImportDirs, watchServerAutoImports } from './auto-imports.ts'
import { keepCachedIslandQuery, normalizeLegacyRouteRules, routeRulesRoutingPlugin } from './route-rules.ts'
import { APP_CONFIG_SCHEMA_ID, RUNTIME_CONFIG_SCHEMA_ID, getAppConfigSchemaModule, getRuntimeConfigSchemaModule, runtimeConfigPlugin } from './runtime-config.ts'
import { ServerAutoImportsPlugin, serverImportSourcesPlugin, serverImportsModulePlugin } from './auto-imports-plugin.ts'
import { unheadDedupePlugin } from './unhead.ts'
import { createNitroFallbackResolvePlugin, createNitroVirtualImporterResolvePlugin, getNitroPackageResolutions } from './nitro-resolve.ts'
import { serverImportsBase } from './imports.ts'
import { resolveNitroRuntimeConfig, resolveNitroTracingChannel } from './options.ts'
import { addDevServerHandlers, collectServerRegistrations, migratedPlugins } from './registrations.ts'
import { setupScanSuffixes } from './scan-suffixes.ts'
import { setupServerModules } from './server-modules.ts'
import { nitroBuildDiagnostics } from './diagnostics.ts'
import { parseNitroMissingDependency } from './missing-dep.ts'
import { ssrSourcemapPlugin } from './sourcemap.ts'

/** Subpath the request-shape extractors are imported from in generated declarations. */
const REQUEST_TYPES_MODULE = `${nitroBuilder.name}/request-types`

const RELATIVE_BASE_URL_RE = /^\.(?:$|\/)/
const PARENT_DIR_RE = /^!?\.\.(?:$|\/)/

const errorChannelHandler = resolve(distDir, 'runtime/handlers/error-channel')

/** Handlers registered only by `nuxt dev`, which are left out of the typed server routes. */
const devInternalHandlers = new Set([
  errorChannelHandler,
  resolve(nitroRuntimeDir, 'internal/routes/dev-tasks'),
])

// App-only aliases Nitro carries in its own alias map, which must not resolve in the server program
const excludedServerAlias = [/^@vue\/.*$/, 'vue', /vue-router/, 'vite/client', /^#imports/, 'vue-demi', /^#app/]

const logLevelMapReverse = {
  silent: 0,
  info: 3,
  verbose: 3,
} satisfies Record<NuxtOptions['logLevel'], NitroConfig['logLevel']>

export async function bundle (nuxt: Nuxt & { _nitro?: Nitro }): Promise<void> {
  const nuxt4Host = isNuxtMajorVersion(4, nuxt)
  const hostRuntime = resolve(distDir, nuxt4Host ? 'runtime/host/nuxt4' : 'runtime/host/nuxt5')
  const compat = createNitroCompat(nuxt, {
    nuxt4Host,
    migratedPlugins: migratedPlugins(nuxt),
    hostH3Entry: '@nuxt/nitro-server/h3',
    runtimeDir: distDir,
    routeRules: resolve(distDir, 'runtime/utils/route-rules'),
    host: hostRuntime,
    imports: serverImportsBase,
  })
  const legacy = compat.legacy
  const viteEnvironment = usesNitroViteEnvironment(nuxt)

  if (nuxt4Host) {
    addTypeTemplate(nuxt4HostTypeTemplate, { nuxt: true, node: true, shared: true, nitro: true })
  }
  compat.setupApp()

  // Resolve config
  // status codes whose error page is server-rendered at build time
  const errorPageOption = nuxt.options.experimental.prerenderErrorPages
  const errorPages = errorPageOption === true ? [404] : errorPageOption || []
  const layerDirs = getLayerDirectories(nuxt)
  const excludePattern = [getLayerNodeModulesExcludePattern(layerDirs.map(dirs => dirs.root))]

  const layerPublicAssetsDirs: Array<{ dir: string, maxAge: number }> = []
  for (const dirs of layerDirs) {
    if (existsSync(dirs.public)) {
      layerPublicAssetsDirs.push({ dir: dirs.public, maxAge: 0 })
    }
  }

  const rootDirWithSlash = withTrailingSlash(nuxt.options.rootDir)

  const moduleEntryPaths: string[] = []
  // the resolved entry file, which `rawPath` is not: a module named by a bare specifier
  // resolves to a directory whose package the compat scope has to be able to name
  const moduleFileDirs: string[] = []
  const moduleMeta: Array<{ name?: string, server?: ServerApi }> = []
  for (const m of nuxt.options._installedModules) {
    const path = m.meta?.rawPath || m.entryPath
    if (path) {
      moduleEntryPaths.push(getDirectory(path))
      moduleFileDirs.push(getDirectory(m.entryPath || path))
      moduleMeta.push({ name: m.meta?.name, server: m.meta?.compatibility?.server })
    }
  }

  const modules = await resolveNuxtModule(rootDirWithSlash, moduleEntryPaths)
  const installedModules = modules.map((dir, index) => ({ dir: toModulePackageDir(dir, moduleFileDirs[index]!), ...moduleMeta[index] }))

  addTemplate(nitroSchemaTemplate)

  const importDirs = new Set<string>()
  if (nuxt.options.nitro.imports !== false) {
    for (const dir of resolveServerImportDirs(nuxt, { nestedUtils: legacy.imports })) {
      importDirs.add(dir)
    }
  }

  // Resolve aliases in user-provided input - so `~~/server/test` will work
  nuxt.options.nitro.plugins ||= []
  nuxt.options.nitro.plugins = nuxt.options.nitro.plugins.map(plugin => plugin ? resolveAlias(plugin, nuxt.options.alias) : plugin)
  nuxt.options.nitro.plugins.unshift(resolve(distDir, 'runtime/plugins/runtime-config'), resolve(distDir, 'runtime/plugins/payload-route-rules'))
  const runtimePayloadExtraction = () => !!nuxt.options.experimental.payloadExtraction && nitro.routing.routeRules.routes.some(r => r.data.isr || r.data.cache)
  nuxt.options.nitro.plugins.push(resolve(distDir, 'runtime/plugins/error-cache-control'), resolve(distDir, 'runtime/plugins/route-rule-readings'))
  nuxt.options.serverHandlers.push({ route: '', middleware: true, handler: resolve(distDir, 'runtime/middleware/route-rule-readings') })
  if (nuxt4Host && (nuxt.options.experimental as { inlineErrorRendering?: boolean }).inlineErrorRendering === false) {
    nuxt.options.nitro.plugins.push(resolve(distDir, 'runtime/plugins/arrival-request'))
  }
  if (viteEnvironment) {
    nuxt.options.nitro.plugins.push(resolve(distDir, 'runtime/plugins/routed-event'))
  }

  for (const asset of [...nuxt.options.nitro.publicAssets || [], ...nuxt.options.nitro.serverAssets || []]) {
    if (asset?.dir) {
      asset.dir = resolveAlias(asset.dir, nuxt.options.alias)
    }
  }

  if (nuxt.options.dev) {
    let reportFs: { allow: string[], deny: string[], strict?: boolean | 'extended' } | undefined
    let viteAllowedHosts: string[] | true | undefined
    nuxt.hook('vite:serverCreated', (server) => {
      const { allow, deny, strict } = server.config.server.fs
      reportFs = { allow, deny: withoutServerDirDeny(deny, nuxt._nitro?.options.output.serverDir), strict }
      viteAllowedHosts = server.config.server.allowedHosts
    })
    nuxt.options.nitro.virtual = defu(nuxt.options.nitro.virtual, {
      '#internal/dev-server-logs-options': () => [
        `export const rootDir = ${JSON.stringify(nuxt.options.rootDir)};`,
        `export const srcDir = ${JSON.stringify(nuxt.options.srcDir)};`,
        `export const reportFs = ${JSON.stringify(reportFs ?? {
          allow: [nuxt.options.workspaceDir, nuxt.options.rootDir, ...getLayerDirectories(nuxt).map(layer => layer.root)],
          deny: [],
        })};`,
        `export const allowedHosts = ${JSON.stringify(resolveAllowedHosts(nuxt.options, viteAllowedHosts))};`,
      ].join('\n'),
    })
    addPlugin({ src: resolve(nuxt.options.appDir, 'plugins/dev-error-overlay.client'), _skipTypes: true })
    if (!nuxt4Host && nuxt.options._appConfigSchemas?.length) {
      nuxt.options.nitro.plugins.push(resolve(distDir, 'runtime/plugins/dev-app-config'))
      nuxt.options.nitro.virtual = defu(nuxt.options.nitro.virtual, {
        [APP_CONFIG_SCHEMA_ID]: () => getAppConfigSchemaModule(nuxt),
      })
    }
  }
  if (nuxt.options.dev && nuxt.options.features.devLogs) {
    addPlugin({ src: resolve(nuxt.options.appDir, 'plugins/dev-server-logs'), _skipTypes: true })
    nuxt.options.nitro.plugins.push(resolve(distDir, 'runtime/plugins/dev-server-logs'))
  }

  // When the base URL is only known at runtime, the `base-url` middleware strips it from incoming
  // requests, so nitro's routes must stay unprefixed for the internally re-dispatched request to
  // match them. A relative base URL is resolved in the browser and never reaches a request path.
  const nitroBaseURL = nuxt.options.experimental.runtimeBaseURL || RELATIVE_BASE_URL_RE.test(nuxt.options.app.baseURL) ? '/' : nuxt.options.app.baseURL
  if (nuxt.options.experimental.runtimeBaseURL) {
    nuxt.options.serverHandlers.unshift({
      route: '',
      middleware: true,
      handler: resolve(distDir, 'runtime/middleware/base-url'),
    })
  }

  // In dev, record per-request CSS (from the builder's module graph) into the
  // request context so the SSR renderer can emit the right stylesheet links.
  if (nuxt.options.dev) {
    nuxt.options.serverHandlers.unshift({
      route: '',
      middleware: true,
      handler: resolve(distDir, 'runtime/middleware/dev-client-css'),
    })
  }

  const islandHandlerPath = JSON.stringify(resolve(distDir, 'runtime/handlers/island'))

  const hasServerPage = (pages?: NuxtPage[]): boolean => {
    return Boolean(pages?.some(p => p.mode === 'server' || hasServerPage(p.children)))
  }

  // the page renderer resolves this specifier whether or not islands are enabled
  nuxt.options.nitro.virtual ||= {}
  nuxt.options.nitro.virtual['#internal/nuxt/island-renderer.mjs'] = () => {
    // sync conditions with /packages/nuxt/src/core/templates.ts#L539
    if (nuxt.options.experimental.componentIslands && (nuxt.options.dev || nuxt.options.experimental.componentIslands !== 'auto' || hasServerPage(nuxt.apps.default?.pages) || nuxt.apps.default?.components?.some(c => c.mode === 'server' && !nuxt.apps.default?.components.some(other => other.pascalName === c.pascalName && other.mode === 'client')))) {
      return `export { default, renderIslandInProcess } from ${islandHandlerPath}`
    }
    return `export default { fetch: () => undefined }\nexport const renderIslandInProcess = undefined`
  }

  // islands need a server renderer, so a client-only app is switched to `ssr: true` with a
  // blanket `ssr: false` route rule; remember the original setting for static output decisions
  const clientOnlyApp = !nuxt.options.ssr
  if (nuxt.options.experimental.componentIslands && clientOnlyApp && nuxt.options.experimental.componentIslands !== 'auto') {
    nuxt.options.ssr = true
    nuxt.options.routeRules['/**'] = defu(nuxt.options.routeRules['/**'], { ssr: false })
  }

  const mockProxy = resolveModulePath('mocked-exports/proxy', { from: import.meta.url })
  const typesDir = nuxt.options.typesDir || nuxt.options.buildDir

  const autoImportPresets = nuxt.options.experimental.nitroAutoImports || legacy.imports
    ? await compat.serverImportsPresets()
    : []

  // TODO: remove the Nitro virtual template context fallback before Nuxt 5 is released
  wrapNitroVirtualTemplates(nuxt, nuxt.options.nitro.virtual)

  const builtInRuntimeDirs = [distDir, compat.distDir].map(dir => withTrailingSlash(resolve(dir, 'runtime')))
  const PAGE_ONLY_ROUTE_RULES = new Set(['ssr', 'streaming', 'appLayout', 'appMiddleware', 'noScripts', 'prerender'])
  const isBuiltInServerPath = (path: string | undefined) => !!path && (builtInRuntimeDirs.some(dir => isWithinDir(path, dir)) || path === '#internal/nuxt/dev-assets-404')
  const routeCouldMatchIsland = (route: string | undefined, baseURL: string, fold: boolean) => {
    if (!route || route === '/' || route === '/**' || route === '/*') { return true }
    const folded = fold ? foldRouteCase(route) : route
    const base = baseURL && baseURL !== '/' ? withoutTrailingSlash(fold ? foldRouteCase(baseURL) : baseURL) : ''
    const stripped = base && (folded === base || folded.startsWith(base + '/')) ? (folded.slice(base.length) || '/') : folded
    // A key that starts with the base may also name an island path whose first segment is the base.
    return pathCouldMatchIsland(stripped) || pathCouldMatchIsland(folded)
  }
  const pathCouldMatchIsland = (path: string) => {
    if (path === '/' || path === '/**' || path === '/*' || path.startsWith('/__nuxt_island')) { return true }
    const firstSegment = path.slice(1).split('/', 1)[0] ?? ''
    return firstSegment.includes('*') || firstSegment.includes(':')
  }
  const serverRuntime = getServerRuntime({
    unheadOptions: '#internal/unhead-options.mjs',
    headConfig: '#internal/unhead.config.mjs',
    // islands depend on the resolved app, which only the app build knows
    prelude: `import { componentIslands as _componentIslands, componentIslandsActive as _componentIslandsActive, islandTeleports as _islandTeleports } from '#internal/nuxt.config.mjs'`,
    overrides: async () => {
      // `href_matches` patterns (URLPattern syntax) for routes served under a
      // `noScripts` route rule, so scripted documents can speculatively
      // prefetch/prerender the full-page navigation the client router forces
      // to them.
      const noScriptsPatterns = [...new Set(mergeMethodRouteRulesRoutes(nitro.routing.routeRules.routes)
        .filter(r => r.data.noScripts)
        .map(r => routeToHrefMatches(r.route)))]
      // `href_matches` patterns for every page route, provided by the pages
      // module; pages served without scripts scope their blanket speculation
      // rules to these (safe-to-GET) same-origin navigations
      const pagePatterns = (nitro.options as { _noScriptsPagePatterns?: string[] })._noScriptsPagePatterns ?? []
      // rou3 patterns for every page route, provided by the pages module when
      // `experimental.early404` is active; the renderer 404s early on paths that
      // cannot match any of them
      const early404Patterns = (nitro.options as { _early404PagePatterns?: string[] })._early404PagePatterns ?? []
      // SPA fallbacks written out as an empty shell, minus any error page that
      // is server-rendered at build time
      const noSSRRoutes = ['/index.html', '/200.html', '/404.html'].filter(route => !errorPages.includes(Number(route.slice(1, -'.html'.length))))
      // page sources for client-only responses, provided by the pages module
      const spaPageSources = !nuxt.options.ssr || nitro.routing.routeRules.routes.some(r => r.data.ssr === false)
        ? (nitro.options as { _spaPageSources?: Record<string, string[]> })._spaPageSources ?? {}
        : {}
      const hasServerIslandRules = (rules: Record<string, unknown>) =>
        Object.entries(rules).some(([key, value]) => !key.startsWith('_') && !PAGE_ONLY_ROUTE_RULES.has(key) && value !== undefined && value !== false)
      const fold = !nuxt.options.router.options.sensitive
      const baseURL = nuxt.options.app.baseURL || '/'
      const matchedIslandRules = createNormalizedRouteRulesRouter(nitro.routing.routeRules.routes, '', fold)
        .matchAll('', normalizeRouteRuleLookupPath('/__nuxt_island/_.json', fold))
      const islandRules = defu({}, ...matchedIslandRules.reverse()) as Record<string, unknown>
      const hasIslandRouteRules = hasServerIslandRules(islandRules)
        || nitro.routing.routeRules.routes.some(r => routeCouldMatchIsland(r.route, baseURL, fold) && hasServerIslandRules(r.data as Record<string, unknown>))
      const hasIslandHandlerOrMiddleware = [...nitro.options.handlers, ...nitro.scannedHandlers].some(h =>
        !isBuiltInServerPath(h.handler)
        && routeCouldMatchIsland(h.route, baseURL, fold),
      ) || nuxt.options.devServerHandlers.some(h => routeCouldMatchIsland(h.route, baseURL, fold))
      const hasUserNitroPlugins = nitro.options.plugins.some(p => !isBuiltInServerPath(p))
      return {
        NUXT_PRERENDER_ERROR_PAGES: JSON.stringify(errorPages),
        NUXT_PRERENDER_NO_SSR_ROUTES: JSON.stringify(noSSRRoutes),
        NUXT_NO_SCRIPTS_PATTERNS: JSON.stringify(noScriptsPatterns),
        NUXT_HAS_NO_SCRIPTS_ROUTES: String(noScriptsPatterns.length > 0),
        NUXT_PAGE_PATTERNS: JSON.stringify(pagePatterns),
        NUXT_EARLY_404: String(early404Patterns.length > 0),
        NUXT_PAGE_MATCHER: compilePageMatcher(early404Patterns),
        NUXT_SPA_PAGE_MATCHER: compilePageMatcher(spaPageSources, !nuxt.options.router.options.sensitive),
        NUXT_RUNTIME_PAYLOAD_EXTRACTION: String(runtimePayloadExtraction()),
        spaTemplate: JSON.stringify(await resolveSpaLoadingTemplate(nuxt)),
        componentIslands: '_componentIslands',
        componentIslandsActive: '_componentIslandsActive',
        islandTeleports: '_islandTeleports',
        islandInProcess: String(!hasIslandRouteRules && !hasIslandHandlerOrMiddleware && !hasUserNitroPlugins),
      }
    },
  }, nuxt)

  const requestedBuilder = nuxt.options.nitro.builder ?? process.env.NITRO_BUILDER
  if (viteEnvironment && requestedBuilder !== undefined && requestedBuilder !== 'vite') {
    nitroBuildDiagnostics.NUXT_B9008({ builder: String(requestedBuilder) })
  }
  const serverBundler = viteEnvironment ? 'vite' : requestedBuilder
  const rspackPath = serverBundler === 'rspack' ? resolveAppBuilderDependency(nuxt, '@rspack/core') : undefined

  // `noExternals: false` adds nothing to the entries below, which the server build needs
  const nitroConfig: NitroConfig = defu({
    ...nuxt.options.nitro,
    routeRules: nuxt.options.routeRules,
    prerender: nuxt.options.prerender,
    runtimeConfig: nuxt.options.runtimeConfig,
    tracingChannel: resolveNitroTracingChannel(nuxt.options),
    noExternals: nuxt.options.nitro.noExternals || undefined,
  }, {
    debug: nuxt.options.debug ? nuxt.options.debug.nitro ?? false : false,
    rootDir: nuxt.options.rootDir,
    workspaceDir: nuxt.options.workspaceDir,
    serverDir: nuxt.options.serverDir,
    dev: nuxt.options.dev,
    devServer: {
      // long enough for in-flight renders to finish, short enough that open sockets reconnect to new code
      drain: { timeout: 10_000 },
    },
    buildDir: nuxt.options.buildDir,
    experimental: {
      asyncContext: nuxt.options.experimental.asyncContext,
      // eslint-disable-next-line @typescript-eslint/no-deprecated
      typescriptBundlerResolution: nuxt.options.future.typescriptBundlerResolution || nuxt.options.typescript?.tsConfig?.compilerOptions?.moduleResolution?.toLowerCase() === 'bundler' || nuxt.options.typescript.serverTsConfig?.compilerOptions?.moduleResolution?.toLowerCase() === 'bundler',
    },
    framework: {
      name: 'nuxt',
      version: nuxtPkg.version || nitroBuilder.version,
      previewCommand: 'npx nuxt preview',
    },
    imports: {
      autoImport: nuxt.options.imports.autoImport,
      dirs: [...importDirs],
      presets: autoImportPresets,
      imports: [
        // only referenced by the asset URLs the builder emits, so left out of the generated types
        {
          as: '__buildAssetsURL',
          name: 'buildAssetsURL',
          from: PATHS_SPECIFIER,
          dtsDisabled: true,
        },
        {
          as: '__publicAssetsURL',
          name: 'publicAssetsURL',
          from: PATHS_SPECIFIER,
          dtsDisabled: true,
        },
        {
          as: 'defineAppConfig',
          name: 'defineAppConfig',
          from: resolve(distDir, 'runtime/utils/config'),
          priority: -1,
        },
      ],
      exclude: [...excludePattern, /[\\/]\.git[\\/]/],
    },
    // TODO: support for bundle analyser: https://github.com/nitrojs/nitro/pull/3628
    scanDirs: layerDirs.map(dirs => dirs.server),
    renderer: {
      handler: resolve(distDir, 'runtime/handlers/renderer'),
    },
    baseURL: nitroBaseURL,
    virtual: {
      '#internal/nuxt.config.mjs': () => nuxt.vfs['#build/nuxt.config.mjs'] || '',
      '#nuxt-compat/runtime': () => `export * from ${JSON.stringify(compat.runtimeEntry() ?? resolve(distDir, 'runtime/utils/compat-stub'))}`,
      // the asset URL helpers the app also uses on the client
      [PATHS_SPECIFIER]: () => nuxt.vfs['#build/paths.mjs'] || '',
      '#internal/nuxt/app-config': () => nuxt.vfs['#build/app.config.mjs']?.replace(/\/\*\* client \*\*\/[\s\S]*\/\*\* client-end \*\*\//, '') || '',
      // the head module's templates, which the renderer config re-exports
      '#internal/unhead-options.mjs': () => nuxt.vfs['#build/unhead-options.mjs'] || '',
      '#internal/unhead.config.mjs': () => nuxt.vfs['#build/unhead.config.mjs'] || '',
      // Dev-only per-request CSS source; overridden by the builder in dev to
      // read its module graph (see `dev-client-css` middleware).
      '#internal/nuxt/dev-client-css': () => `export const getDevClientCss = () => []`,
      '#internal/nuxt/error-channel': () => nuxt.options.dev
        ? `export * from ${JSON.stringify(resolve(distDir, 'runtime/utils/error-channel'))}`
        : 'export {}',
      '#internal/nuxt/nitro-config.mjs': () => [
        `export const NUXT_ERROR_CHANNEL = ${JSON.stringify(nuxt.options.devServer.errorChannel)}`,
        `export const NUXT_DEV_LOGS = ${!!nuxt.options.features.devLogs}`,
        `export const NUXT_ASYNC_CONTEXT = ${!!nuxt.options.experimental.asyncContext}`,
        `export const NUXT_SHARED_DATA = ${!!nuxt.options.experimental.sharedPrerenderData}`,
      ].join('\n'),
    },
    routeRules: {
      '/**': typeof nuxt.options.experimental.ssrStreaming === 'object' && nuxt.options.experimental.ssrStreaming.enabled
        ? { ssr: true, streaming: true }
        : { ssr: true },
      '/__nuxt_error': { cache: false },
    },
    // nitro otherwise resolves these from the project, installing them if they are missing
    deps: {
      paths: {
        ...rspackPath ? { '@rspack/core': rspackPath } : {},
        rolldown: resolveModulePath('rolldown', { from: import.meta.url }),
        unenv: resolveModulePath('unenv', { from: import.meta.url }),
        unstorage: resolveModulePath('unstorage', { from: import.meta.url }),
      },
    },
    publicAssets: [
      nuxt.options.dev
        ? {
            dir: resolve(nuxt.options.buildDir, 'dist/client'),
            maxAge: 0,
          }
        : {
            dir: join(nuxt.options.buildDir, 'dist/client', nuxt.options.app.buildAssetsDir),
            maxAge: 31536000 /* 1 year */,
            baseURL: nuxt.options.app.buildAssetsDir,
            ignore: false,
          },
      ...layerPublicAssetsDirs,
    ],
    prerender: {
      ignoreUnprefixedPublicAssets: true,
      failOnError: true,
      concurrency: cpus().length * 4 || 4,
      routes: [],
    },
    sourcemap: !!nuxt.options.sourcemap.server,
    traceDeps: [
      // force include files used in generated code from the runtime-compiler
      ...(nuxt.options.vue.runtimeCompiler)
        ? [
            ...nuxt.options.modulesDir.reduce<string[]>((targets, path) => {
              const serverRendererPath = resolve(path, 'vue/server-renderer/index.js')
              if (existsSync(serverRendererPath)) { targets.push(serverRendererPath) }
              return targets
            }, []),
          ]
        : [],
    ],
    noExternals: [
      ...(nuxt.options.dev
        ? []
        : [
            '@nuxt/',
            nuxt.options.buildDir,
          ]),
      ...nuxt.options.build.transpile.filter((i): i is string => typeof i === 'string').map(toTranspileNoExternal),
      // path entries apply when nitro bundles with rollup; in the vite dev
      // environment `noExternal` is matched against the bare package name
      'nuxt/dist',
      'nuxt-nightly/dist',
      /^nuxt(?:-nightly)?$/,
      distDir,
      compat.distDir,
      // Ensure app config files have auto-imports injected even if they are pure .js files
      ...layerDirs.map(dirs => join(dirs.app, 'app.config')),
      // otherwise externalised in development and prerendering, where Node cannot import them
      NON_JS_FILE_RE,

    ],
    alias: {
      ...compat.aliases(),

      '#internal/nuxt/host': hostRuntime,

      // Vue 3 mocks
      ...nuxt.options.vue.runtimeCompiler
        ? {}
        : {
            'estree-walker': mockProxy,
            '@babel/parser': mockProxy,
            '@vue/compiler-core': mockProxy,
            '@vue/compiler-dom': mockProxy,
            '@vue/compiler-ssr': mockProxy,
          },
      '@vue/devtools-api': resolveModulePath('vue-devtools-stub', { from: import.meta.url }),

      // Nuxt aliases
      ...nuxt.options.alias,
    },
    replace: viteEnvironment ? {} : getServerReplacements(nuxt),
    rollupConfig: {
      output: {
        generatedCode: {
          symbols: true, // temporary fix for https://github.com/vuejs/core/issues/8351
        },
      },
      plugins: [],
    },
    // production builds are reported through the `build:*` hooks, so Nitro only prints warnings and errors
    logLevel: nuxt.options.dev || nuxt.options.logLevel === 'silent' ? logLevelMapReverse[nuxt.options.logLevel] : 1,
  } satisfies NitroConfig)

  if (serverBundler === undefined || serverBundler === 'rolldown' || serverBundler === 'vite') {
    // don't try to resolve rolldown options from the tsconfig we generate
    nitroConfig.rolldownConfig = defu(nitroConfig.rolldownConfig, { tsconfig: false as const })
  }

  if (nuxt.options.sourcemap.server === 'nosource') {
    nitroConfig.rollupConfig!.output!.sourcemapExcludeSources ??= true
  }

  if (nitroConfig.imports) {
    nitroConfig.imports.imports ||= []
    nitroConfig.imports.imports.push({
      name: 'useAppConfig',
      from: resolve(distDir, 'runtime/utils/app-config'),
      typeFrom: 'nuxt/server',
      priority: -1,
    })
  }

  // add error handler
  if (!nitroConfig.errorHandler && (nuxt.options.dev || !nuxt.options.experimental.noVueServer)) {
    nitroConfig.errorHandler = resolve(distDir, 'runtime/handlers/error')
  }

  // Resolve user-provided paths
  nitroConfig.serverDir = resolve(nuxt.options.rootDir, nuxt.options.srcDir, nitroConfig.serverDir as string)
  nitroConfig.ignore ||= []
  nitroConfig.ignore.push(...resolveIgnorePatterns(nitroConfig.serverDir).filter(p => !PARENT_DIR_RE.test(p)))

  if (nuxt.options.experimental.payloadExtraction) {
    setupPayloadRouteRules(nuxt, { nuxt4Host })
  }

  if (nuxt.options.experimental.appManifest) {
    setupAppManifest(nuxt, nitroConfig, { baseURL: nitroBaseURL, typesDir })
  } else {
    // stub alias to allow vite to resolve import
    nuxt.options.alias['#app-manifest'] = mockProxy
  }

  // With the Nitro Vite environment, modules backed by a build output are resolved by
  // `NuxtBuildOutputsPlugin` in the ssr environment, which can defer the ones whose value
  // is only final once that environment has bundled. The nitro environment resolves
  // `entryChunkName` and `entryIds` too, so those are registered either way.
  const NITRO_ENV_OUTPUTS = new Set<keyof NuxtBuildOutputs>(['entryChunkName', 'entryIds'])
  for (const [specifier, module] of Object.entries(serverRuntime.modules)) {
    if (specifier in nitroConfig.virtual!) {
      continue
    }
    if (viteEnvironment && module.output && !NITRO_ENV_OUTPUTS.has(module.output)) {
      continue
    }
    nitroConfig.virtual![specifier] = () => module.code()
  }

  const nitroDecoratorSetup = new WeakMap<NitroConfig, Promise<void>>()
  const setupNitroDecorators = (nitroConfig: NitroConfig) => {
    const existingSetup = nitroDecoratorSetup.get(nitroConfig)
    if (existingSetup) {
      return existingSetup
    }

    const setup = (async () => {
      const nitroDecoratorDeps = ['@rollup/plugin-babel', '@babel/plugin-proposal-decorators', '@babel/plugin-syntax-typescript']
      const result = await ensureDependencyInstalled(nitroDecoratorDeps, {
        rootDir: nuxt.options.rootDir,
        searchPaths: nuxt.options.modulesDir,
        from: import.meta.url,
      })

      if (result !== true) {
        bundlerDiagnostics.NUXT_B7009({ deps: result.map(d => `\`${d}\``).join(' and '), installCommand: await getAddDependencyCommand(result, nuxt.options.rootDir, { dev: true }) })
      }

      if (result === true) {
        const [{ babel }, { default: jsTokens }] = await Promise.all([import('@rollup/plugin-babel'), import('js-tokens')])
        // `@rollup/plugin-babel` v6 passes `filter` the id alone
        const mayContainDecorators = (jsx: boolean) => (_id: string, code?: string) => code === undefined || (MAY_CONTAIN_DECORATOR_RE.test(code) && hasDecoratorSyntax(code, jsTokens, jsx))
        nitroConfig.rollupConfig!.plugins = toArray(await nitroConfig.rollupConfig!.plugins || [])
        nitroConfig.rollupConfig!.plugins!.unshift(
          babel({
            babelHelpers: 'bundled',
            configFile: false,
            extensions: ['.ts', '.js', '.mjs', '.mts'],
            filter: mayContainDecorators(false),
            plugins: [
              // Syntax plugin allows Babel to parse TypeScript without transforming it,
              // since the actual TS stripping is handled later by the bundler's esbuild plugin.
              ['@babel/plugin-syntax-typescript', { isTSX: false }],
              ['@babel/plugin-proposal-decorators', { version: '2023-11' }],
            ],
          }),
          babel({
            babelHelpers: 'bundled',
            configFile: false,
            extensions: ['.tsx', '.jsx'],
            filter: mayContainDecorators(true),
            // Babel 7 reads `isTSX` (and strips other `jsx` parser plugins); Babel 8 only reads `parserOpts`.
            parserOpts: { plugins: ['jsx'] },
            plugins: [
              ['@babel/plugin-syntax-typescript', { isTSX: true }],
              ['@babel/plugin-proposal-decorators', { version: '2023-11' }],
            ],
          }),
        )
      }
    })()

    nitroDecoratorSetup.set(nitroConfig, setup)
    setup.catch(() => nitroDecoratorSetup.delete(nitroConfig))
    return setup
  }

  // Add decorator support via Babel when experimental.decorators is enabled.
  if (nuxt.options.experimental.decorators) {
    if (nuxt.options.dev) {
      nuxt.hook('nitro:build:before', nitro => setupNitroDecorators(nitro.options))
    } else {
      await setupNitroDecorators(nitroConfig)
    }
  }

  // Register nuxt protection patterns
  nitroConfig.rollupConfig!.plugins = await nitroConfig.rollupConfig!.plugins || []
  nitroConfig.rollupConfig!.plugins = toArray(nitroConfig.rollupConfig!.plugins)

  const sharedDir = withTrailingSlash(resolve(nuxt.options.rootDir, nuxt.options.dir.shared))
  const relativeSharedDir = withTrailingSlash(relative(nuxt.options.rootDir, resolve(nuxt.options.rootDir, nuxt.options.dir.shared)))
  const sharedPatterns = [/^#shared\//, new RegExp('^' + escapeRE(sharedDir)), new RegExp('^' + escapeRE(relativeSharedDir))]
  const trace = nuxt.options.dev ? true : 'lazy' as const
  // Both matchers share a single plugin instance so eager tracing parses each module once.
  const serverProtectionConfig = {
    cwd: nuxt.options.rootDir,
    trace,
    matchers: [
      {
        include: sharedPatterns,
        patterns: createImportProtectionPatterns(nuxt, { context: 'shared' as const }),
      },
      {
        patterns: createImportProtectionPatterns(nuxt, { context: 'nitro-app' as const }),
        exclude: [/node_modules[\\/]nitro(?:pack)?(?:-nightly)?[\\/]|(packages|@nuxt)[\\/]nitro-server(?:-nightly)?[\\/](src|dist)[\\/]runtime[\\/]/, ...sharedPatterns],
      },
    ],
  }
  const serverProtectionIdFilter = trace !== true ? createServerImportProtectionIdFilter(serverProtectionConfig.matchers) : undefined
  for (const plugin of toArray(ImpoundPlugin.rollup(serverProtectionConfig))) {
    // the specifier is checked before any alias or resolver on every server build
    if (typeof plugin.resolveId === 'function') {
      plugin.resolveId = serverProtectionIdFilter
        ? { order: 'pre', filter: { id: serverProtectionIdFilter }, handler: plugin.resolveId }
        : { order: 'pre', handler: plugin.resolveId }
    }
    nitroConfig.rollupConfig!.plugins!.push(plugin)
  }

  nitroConfig.rollupConfig!.plugins!.push(runtimeConfigPlugin(resolve(distDir, 'runtime/runtime-config'), { strict: !nuxt.options.dev }))
  nitroConfig.virtual![RUNTIME_CONFIG_SCHEMA_ID] = () => getRuntimeConfigSchemaModule(nuxt, nitro)
  nitroConfig.rollupConfig!.plugins!.push(unheadDedupePlugin(nuxt.options.appDir))

  nitroConfig.rollupConfig!.plugins!.push(routeRulesRoutingPlugin(() => nitro, {
    fold: !nuxt.options.router.options.sensitive,
    generatedPayloadKeys: () => nuxt.options._payloadRouteRuleKeys,
    dynamicPayloadKeys: () => nuxt.options._dynamicPayloadRouteRuleKeys,
    payloadFilename: nuxt4Host && (nuxt.options.experimental as { renderJsonPayloads?: boolean }).renderJsonPayloads === false ? '_payload.js' : '_payload.json',
    payloadRequests: () => nuxt.options.dev ? 'always' : nuxt.options.ssr === false ? 'never' : runtimePayloadExtraction() ? 'always' : nuxt.options.experimental.payloadExtraction !== false ? 'prerender' : 'never',
  }))

  compat.beforeNitroConfig(nitroConfig)

  // Nitro serialises mount options with `JSON.stringify`, so the patterns have to go
  // through the fs driver's `ignore` option rather than a `watchOptions.ignored` matcher.
  const devStorageIgnore = (base?: string) => toFsDriverIgnorePatterns([
    '**/node_modules',
    ...resolveIgnorePatterns(base),
  ])
  // read-only mounts of the project sources, available in development and while prerendering
  const sourceKV = {
    root: {
      driver: 'fs',
      readOnly: true,
      base: nitroConfig.rootDir,
      ignore: devStorageIgnore(),
    },
    src: {
      driver: 'fs',
      readOnly: true,
      base: nitroConfig.serverDir,
      ignore: devStorageIgnore(nuxt.options.serverDir),
    },
  } satisfies NitroConfig['kv']
  for (const env of ['$development', '$prerender'] as const) {
    nitroConfig[env] = { ...nitroConfig[env], kv: { ...sourceKV, ...nitroConfig[env]?.kv } }
  }

  const cacheDriverPath = join(distDir, 'runtime/utils/cache-driver.mjs')
  const cacheDriverOption = isWindows ? pathToFileURL(cacheDriverPath).href : cacheDriverPath

  // Types for Nitro's auto-imported/augmented dependencies are resolved from the copies Nitro
  // uses at runtime, unless the project depends on them directly.
  const nitroTypePackages = [
    ...nitroImplicitDependencies,
    'nitro/app',
    'nitro/builder',
    'nitro/cache',
    'nitro/config',
    'nitro/context',
    'nitro/database',
    'nitro/h3',
    'nitro/meta',
    'nitro/runtime-config',
    'nitro/kv',
    'nitro/storage',
    'nitro/task',
    'nitro/types',
  ].filter(pkg => !nuxt._dependencies?.has(packageName(pkg)))
  // route rule augmentations are declared on `h3/rules`, so a project has to resolve it to the
  // same copy of h3 for them to apply, even when it depends on another copy of `h3`
  nitroTypePackages.push('h3/rules')
  let resolvedTypePathsPromise: Promise<[Record<string, [string]>, Record<string, [string]>, Record<string, [string]>]> | undefined
  const getNitroTypePaths = () => resolvedTypePathsPromise ??= Promise.all([
    resolveNitroTypePaths(nitroTypePackages),
    resolveNitroTypePaths(nitroTypePackages, { entry: true }),
    resolveNitroTypePaths(compat.typePackages(nitroTypePackages)),
  ])

  // Extend nitro config with hook
  await nuxt.callHook('nitro:config', nitroConfig)

  // after the hook, so rules and registrations contributed by modules are covered too
  normalizeLegacyRouteRules(nitroConfig.routeRules, { nuxt4Host, legacyConfig: legacy.config })
  for (const key in nitroConfig.routeRules) {
    assertSupportedRouteRuleKey(key, 'any')
  }
  if (nuxt.options.experimental.componentIslands) {
    keepCachedIslandQuery(nitroConfig, !nuxt.options.router.options.sensitive)
  }
  normalizeAppMiddlewareRules(nitroConfig.routeRules)
  const unusedVariants = collectServerRegistrations(nuxt, nitroConfig)

  await compat.afterNitroConfig(nitroConfig, { installedModules, unusedVariants })
  const nitroResolutions = getNitroPackageResolutions()
  nitroConfig.rollupConfig ||= {}
  nitroConfig.rollupConfig.plugins = toArray(nitroConfig.rollupConfig.plugins || [])
  nitroConfig.rollupConfig.plugins.unshift(createNitroVirtualImporterResolvePlugin(nitroResolutions))
  nitroConfig.rollupConfig.plugins.push(createNitroFallbackResolvePlugin(nitroResolutions, () => nuxt._nitro?.options.exportConditions))
  const watchScanSuffixes = await setupScanSuffixes(nuxt, nitroConfig, compat.keepScanSuffixes)
  setupServerModules(nuxt, nitroConfig)
  nitroConfig.alias = sortAliasesByPrecedence(nitroConfig.alias!)

  const autoImports = createServerAutoImports(nuxt, nitroConfig.imports || { autoImport: false }, typesDir, {
    nestedUtilsDirs: nuxt.options.nitro.imports !== false && !legacy.imports ? resolveNestedServerUtilsDirs(nuxt) : [],
    disabledPresets: nuxt.options.nitro.imports !== false && autoImportPresets.length === 0 ? () => compat.serverImportsPresets() : undefined,
    nitroV2CompatActive: compat.isActive,
  })
  // only for the server bundle: `nuxt.options.alias['#imports']` belongs to the app context
  nitroConfig.alias ||= {}
  nitroConfig.alias['#imports/server'] = autoImports.importsModulePath
  // deprecated, and deliberately left out of the server tsconfig: typing it would give a handler
  // an `any` return type, silently costing the route its response type
  nitroConfig.alias['#imports'] = autoImports.importsModulePath
  nitroConfig.rollupConfig!.plugins!.push(serverImportsModulePlugin(autoImports), serverImportSourcesPlugin(autoImports))

  const nitroBuildDir = resolve(nitroConfig.rootDir!, nitroConfig.buildDir!)
  if (autoImports.enabled) {
    nitroConfig.rollupConfig!.plugins!.push(ServerAutoImportsPlugin.rolldown({
      autoImports,
      buildDir: nitroBuildDir,
      exclude: (nitroConfig.imports as ServerImportsOptions).exclude ?? [],
      sourcemap: !!nuxt.options.sourcemap.server,
    }))
  }

  // nitro chains the maps of the `vite/services` chunks it builds itself, not of a server build the
  // app builder has already written to `buildDir`
  if (!nuxt.options.dev && !viteEnvironment && nitroConfig.sourcemap) {
    nitroConfig.rollupConfig!.plugins!.push(ssrSourcemapPlugin([join(nuxt.options.buildDir, 'dist/server')]))
  }

  if (nitroConfig.static && nuxt.options.dev) {
    nitroConfig.routeRules ||= {}
    nitroConfig.routeRules['/**'] = defu(nitroConfig.routeRules['/**'], { prerender: true })
  }

  if (viteEnvironment) {
    nitroConfig.renderer = undefined
  }

  // after the hook, which receives `nuxt.options.runtimeConfig` itself
  nitroConfig.runtimeConfig = resolveNitroRuntimeConfig(nitroConfig.runtimeConfig)

  // after every source of config, so no hook or `$env` override can re-enable an install that
  // would re-enter the package manager running `prepare` from `postinstall`
  if (nuxt.options._prepare) {
    for (const config of [nitroConfig, ...environmentOverrides(nitroConfig)]) {
      config.deps = { ...config.deps, install: false }
    }
  }

  // Init nitro
  nuxt._perf?.startPhase('nitro:createNitro')
  let nitro: Nitro
  try {
    nitro = await createNitro(nitroConfig, {
      compatibilityDate: nuxt.options.compatibilityDate,
      dotenv: nuxt.options._loadOptions?.dotenv,
    })
  } catch (error) {
    const missing = parseNitroMissingDependency(error)
    if (!missing) {
      throw error
    }
    throw buildDiagnostics.NUXT_B1039({
      name: missing.name,
      reason: missing.reason,
      installCommand: await getAddDependencyCommand(missing.spec, nuxt.options.rootDir, { dev: missing.dev }),
      cause: error,
    }, { method: 'error' })
  } finally {
    nuxt._perf?.endPhase('nitro:createNitro')
  }

  // nitro registers `<rootDir|scanDirs>/public` in development even when they are missing, so record
  // which of those directories it registered before a module can add or move an entry
  const registeredDirs = new Set([nitro.options.rootDir, ...nitro.options.scanDirs].map(dir => resolve(dir, 'public')))
  const configuredDirs = new Set((nitro.options._c12.config.publicAssets || [])
    .flatMap(asset => asset?.dir ? [resolve(nitro.options.rootDir, asset.dir)] : []))
  const defaultPublicAssets = new Map((nitro.options.publicAssets || []).flatMap(asset =>
    asset?.dir && registeredDirs.has(asset.dir) && !configuredDirs.has(asset.dir) ? [[asset, asset.dir] as const] : []))

  await compat.afterCreateNitro(nitro, sourceKV)

  // TODO: remove when devtools gains support for nitro v3
  // @ts-expect-error devtools calls storage.watch() and storage.getMount()
  nitro.storage ||= { watch: () => {}, getMount: () => ({}) }

  // For full-static output, ensure payload extraction is not disabled
  if (!clientOnlyApp && nitro.options.static && nuxt.options.experimental.payloadExtraction === false) {
    bundlerDiagnostics.NUXT_B7015()
  }

  // Trigger Nitro reload when SPA loading template changes
  if (nuxt.options.dev) {
    const spaLoadingTemplateFilePath = await resolveSpaLoadingTemplatePath(nuxt)
    nuxt.hook('builder:watch', async (_event, relativePath) => {
      const path = resolve(nuxt.options.srcDir, relativePath)
      if (path === spaLoadingTemplateFilePath) {
        await nitro.hooks.callHook('build:reload')
      }
    })
  }

  watchServerAutoImports(nuxt, nitro, autoImports, nitroConfig.imports ? nitroConfig.imports.dirs ?? [] : [])

  const cacheDir = resolve(nuxt.options.buildDir, 'cache/nitro/prerender')
  if (existsSync(cacheDir)) {
    await fsp.rm(cacheDir, { recursive: true, force: true }).catch(() => {})
  }
  nitro.options._config.kv = defu(nitro.options._config.kv, {
    'internal:nuxt:prerender': {
      // TODO: resolve upstream where file URLs are not being resolved/inlined correctly
      driver: cacheDriverOption,
      base: cacheDir,
    },
  })

  failOnPrerenderErrors(nitro)

  // the prerenderer copies `virtual` from the server, but its runtime config comes from `_config`
  nitro.hooks.hook('prerender:init', (prerenderer) => {
    prerenderer.options.virtual[RUNTIME_CONFIG_SCHEMA_ID] = () => getRuntimeConfigSchemaModule(nuxt, prerenderer)
  })

  if (viteEnvironment) {
    // the vite `define` does not reach the prerenderer, which nitro bundles separately
    nitro.hooks.hook('prerender:config', (config) => {
      config.replace = { ...getServerReplacements(nuxt), ...config.replace }
    })
  }

  // Expose nitro to modules and kit
  nuxt._nitro = nitro
  setServerBuild({
    name: 'nitro',
    label: 'Nitro',
    target: () => nitro.options.preset,
    targetLabel: 'preset',
    output: {
      dir: () => withoutTrailingSlash(nitro.options.output.dir),
      publicDir: () => withoutTrailingSlash(nitro.options.output.publicDir),
      serverDir: () => withoutTrailingSlash(nitro.options.output.serverDir),
    },
    capabilities: { server: true, dev: true },
    imports: () => autoImports.getImports(),
    declarations: exclude => autoImports.renderDeclarations(exclude),
    // bare specifiers, so that the app and SSR bundles import them rather than inlining
    // them: the copy that answers is the one this build bundles, not nitro's stub
    runtime: {
      fetch: 'nitro',
      runtimeConfig: 'nitro/runtime-config',
      server: resolve(distDir, 'runtime/server'),
    },
    preview: { command: () => nitro.options.commands.preview },
    deploy: { command: () => resolveNitroDeployCommand(nitro.options.commands.deploy, nitro.options) },
    canReuseSsrBuild: environment => canReuseSsrBuild(nitro, environment, nuxt.options.typesDir),
    getServerBuildCacheKey: environment => getNitroBuildCacheKey(nuxt, nitro, environment),
  }, nuxt)
  await nuxt.callHook('nitro:init', nitro)

  // TODO: remove the Nitro virtual template context fallback before Nuxt 5 is released
  wrapNitroVirtualTemplates(nuxt, nitro.options.virtual, new Set(Object.keys(serverRuntime.modules)))

  // a missing `dir` is otherwise silent: nitro registers the base URL and serves a hard 404 from it
  nitro.hooks.hook('build:config', () => {
    for (const asset of nitro.options.publicAssets || []) {
      if (!asset?.dir) { continue }
      // dirs within the build dir are generated later in the build
      const isGenerated = !relative(nuxt.options.buildDir, asset.dir).startsWith('..')
      if (!existsSync(asset.dir) && !isGenerated && defaultPublicAssets.get(asset) !== asset.dir) {
        bundlerDiagnostics.NUXT_B7023({
          dir: asset.dir,
          baseURL: joinURL('/', asset.baseURL || '/', '**'),
          resolvedFrom: 'your project root',
        })
      }
    }
  })

  // Modules add aliases from `nitro:init`, and Nitro v3 resolves them in
  // insertion order, so a short prefix registered first shadows a longer key.
  nitro.options.alias = sortAliasesByPrecedence(nitro.options.alias)

  // Modules that bypass kit and push handlers or plugins into `nitro.options`
  // are nitro v2 code too, and are only visible now.
  compat.afterNitroInit(nitro)
  watchScanSuffixes(nitro)

  // Instrument Nitro rollup plugins for perf tracking
  if (nuxt._perf) {
    const perf = nuxt._perf
    nitro.hooks.hook('prerender:config', () => perf.startPhase('nitro:prerender'))
    nitro.hooks.hook('prerender:done', () => perf.endPhase('nitro:prerender'))
    nitro.hooks.hook('build:config', (_nitro, { rollup, rolldown }) => {
      timePluginHooks(perf, ((rollup ?? rolldown)?.plugins || []) as unknown[])
    })
  }

  nuxt['~runtimeDependencies'] ||= []
  nuxt['~runtimeDependencies']!.push(
    ...runtimeDependencies,
    'unhead', '@unhead/vue', 'unstorage',
    // ensure we only have one version of vue if nitro is going to inline anyway
    ...nitro.options.inlineDynamicImports ? ['vue', '@vue/server-renderer'] : [],
  )

  addVitePlugin({
    name: 'nuxt:nitro:ssr-conditions',
    configEnvironment (name, config) {
      if (name === 'ssr') {
        config.resolve ||= {}
        // nitro's vite environment sets conditions for its dev runner (`workerd` excludes `node`)
        config.resolve.conditions = viteEnvironment && config.resolve.conditions
          ? getSsrResolveConditions(config.resolve.conditions)
          : getSsrResolveConditions(config.resolve.conditions, withoutWasmConditions(nitro.options.exportConditions))
      }
    },
  })

  addVitePlugin({
    name: 'nuxt:nitro:shared-external',
    configEnvironment (name, config) {
      if (name !== 'ssr') { return }
      config.build ||= {}
      config.build.rolldownOptions ||= {}
      const external = config.build.rolldownOptions.external ||= []
      if (Array.isArray(external)) {
        external.push(new RegExp('^' + escapeRE(sharedDir)))
      }
    },
  })

  addVitePlugin({
    name: 'nuxt:nitro:config',
    configEnvironment (name) {
      if (name === 'client') {
        return {
          optimizeDeps: {
            exclude: [
              'nitro/h3',
            ],
          },
        }
      }
    },
  })

  // Tree-shake Vue feature flags for non-node Nitro targets
  addVitePlugin({
    name: 'nuxt:nitro:vue-feature-flags',
    applyToEnvironment: environment => environment.name === 'ssr' && environment.config.isProduction,
    configResolved (config) {
      for (const key in config.define) {
        if (key.startsWith('__VUE')) {
          nitro.options.replace[key] = config.define[key]
        }
      }
    },
  })

  // Connect vfs storages
  const nitroVfs = nitro.vfs
  nitro.vfs = new Proxy(nitroVfs, {
    get (target, prop: string) {
      return Reflect.get(target, prop) || { render: () => nuxt.vfs[prop] }
    },
    set (target, prop: string, value) {
      return Reflect.set(target, prop, value)
    },
  })

  // Connect hooks
  nuxt.hook('close', () => nitro.hooks.callHook('close'))
  nitro.hooks.hook('prerender:routes', (routes) => {
    return nuxt.callHook('prerender:routes', { routes })
  })
  if (!nuxt.options.dev) {
    reportNitroPrerender(nitro, nuxt)
  }

  // Enable runtime compiler client side
  if (nuxt.options.vue.runtimeCompiler) {
    addVitePlugin({
      name: 'nuxt:vue:runtime-compiler',
      applyToEnvironment: environment => environment.name === 'client',
      enforce: 'pre',
      resolveId (id, importer) {
        if (id === 'vue') {
          return this.resolve('vue/dist/vue.esm-bundler', importer, { skipSelf: true })
        }
      },
    })
    for (const hook of ['webpack:config', 'rspack:config'] as const) {
      nuxt.hook(hook, (configuration) => {
        const clientConfig = configuration.find(config => config.name === 'client')
        clientConfig!.resolve ??= {}
        clientConfig!.resolve.alias ??= {}
        if (Array.isArray(clientConfig!.resolve!.alias)) {
          clientConfig!.resolve!.alias.push({
            name: 'vue',
            alias: 'vue/dist/vue.esm-bundler',
          })
        } else {
          clientConfig!.resolve!.alias!.vue = 'vue/dist/vue.esm-bundler'
        }
      })
    }
  }

  addDevServerHandlers(nitro.options.devHandlers, nuxt.options.devServerHandlers)
  if (nuxt.options.dev) {
    const [{ defineEventHandler }, { vouchForLoopbackPeer }, { DEV_PEER_TOKEN_ENV }] = await Promise.all([
      import('nitro/h3'),
      import('./dev-request.ts'),
      import('nuxt/internal/dev/peer'),
    ])
    nitro.options.plugins.push(resolve(distDir, 'runtime/plugins/dev-errors'))
    nitro.options.plugins.unshift(resolve(distDir, 'runtime/plugins/dev-hooks'))
    nitro.options.handlers.unshift({
      route: joinURL(nuxt.options.devServer.errorChannel, '**'),
      lazy: true,
      handler: errorChannelHandler,
    })
    const peerToken = process.env[DEV_PEER_TOKEN_ENV] ||= randomBytes(32).toString('base64url')
    const errorChannel = nuxt.options.devServer.errorChannel
    const channelPaths = [...new Set([errorChannel, joinURL(nuxt.options.app.baseURL, errorChannel)].map(path => withTrailingSlash(path)))]
    nitro.options.devHandlers.unshift({
      route: '/**',
      middleware: true,
      handler: defineEventHandler(event => vouchForLoopbackPeer(event, channelPaths, peerToken)),
    })
  }
  if (!viteEnvironment) {
    nitro.options.handlers.unshift({
      route: '/__nuxt_error',
      lazy: true,
      handler: resolve(distDir, 'runtime/handlers/renderer'),
    })
  }

  // TODO: refactor into a module when this is more full-featured
  // add Chrome devtools integration
  if (nuxt.options.experimental.chromeDevtoolsProjectSettings) {
    const [{ defineEventHandler }, { isLocalDevRequest, isLoopbackPeer }] = await Promise.all([
      import('nitro/h3'),
      import('./dev-request.ts'),
    ])
    const cacheDir = resolve(nuxt.options.rootDir, 'node_modules/.cache/nuxt')
    let projectConfiguration = await readFile(join(cacheDir, 'chrome-workspace.json'), 'utf-8')
      .then(r => JSON.parse(r))
      .catch(() => null)

    if (!projectConfiguration) {
      projectConfiguration = { uuid: randomUUID() }
      await mkdir(cacheDir, { recursive: true })
      await writeFile(join(cacheDir, 'chrome-workspace.json'), JSON.stringify(projectConfiguration), 'utf-8')
    }

    nitro.options.devHandlers.push({
      route: '/.well-known/appspecific/com.chrome.devtools.json',
      handler: defineEventHandler((event) => {
        // The response discloses the absolute project root and a stable workspace UUID, so
        // require a genuine loopback peer: `isLocalDevRequest` alone is forgeable by a
        // non-browser LAN client sending `Host: localhost`.
        if (!isLoopbackPeer(event) || !isLocalDevRequest(event, getDevHandlerAllowedHosts(nuxt))) {
          event.res.status = 403
          return 'Forbidden'
        }
        return {
          workspace: {
            ...projectConfiguration,
            root: nuxt.options.rootDir,
          },
        }
      }),
    })
  }

  if (!nuxt.options.dev && nuxt.options.experimental.noVueServer) {
    nitro.hooks.hook('build:config', (nitro) => {
      if (nitro.options.preset === 'nitro-prerender') {
        nitro.options.errorHandler = resolve(distDir, 'runtime/handlers/error')
        return
      }
      const nuxtErrorHandler = nitro.options.handlers.findIndex(h => h.route === '/__nuxt_error')
      if (nuxtErrorHandler >= 0) {
        nitro.options.handlers.splice(nuxtErrorHandler, 1)
      }

      nitro.options.renderer = undefined
    })
  }

  // Nitro discovers file-based handlers by scanning, so they are only visible to Nuxt's typed
  // `$fetch` if reported here. Patterns are resolved through rou3, the router that will serve the
  // request, so the generated types and the routing cannot disagree about what a route matches.
  nuxt.hook('server:routes', (routes, context) => {
    context.requestTypes = {
      module: REQUEST_TYPES_MODULE,
      body: 'RequestBodyOf',
      query: 'RequestQueryOf',
      headers: 'RequestHeadersOf',
      response: 'ResponseBodyOf',
    }

    for (const handler of [...nitro.scannedHandlers, ...nitro.options.handlers]) {
      if (!handler.route || devInternalHandlers.has(normalize(handler.handler))) { continue }
      // an optional parameter matches with and without the segment, so it resolves to two routes
      for (const nodeKey of routeNodeKeys(handler.route)) {
        routes.push({
          segments: toRouteSegments(nodeKey),
          route: handler.route,
          method: handler.method,
          handler: handler.handler,
          middleware: handler.middleware,
        })
      }
    }
  })

  // Add typed route responses
  nuxt.hook('prepare:types', async (opts) => {
    // `tsconfig.server.json` maps `#imports` here, so it has to exist before anything resolves it
    const [[nitroTypePaths, nitroNodeTypePaths, compatTypePaths]] = await Promise.all([
      getNitroTypePaths(),
      autoImports.writeTypes(),
    ])
    opts.serverTsConfig.compilerOptions ||= {}
    opts.serverTsConfig.compilerOptions.paths ||= {}
    opts.serverTsConfig.compilerOptions.paths['#imports/server'] = [relativeWithDot(typesDir, autoImports.importsModulePath)]

    // `#imports/server` resolves in the app program too, so a handler importing from it still
    // yields a return type for the generated route types
    opts.tsConfig.compilerOptions ||= {}
    opts.tsConfig.compilerOptions.paths ||= {}
    opts.tsConfig.compilerOptions.paths['#imports/server'] = [relativeWithDot(typesDir, autoImports.importsModulePath)]
    opts.serverReferences.push({ path: autoImports.globalsPath })

    Object.assign(opts.tsConfig.compilerOptions.paths, nitroTypePaths)
    Object.assign(opts.serverTsConfig.compilerOptions.paths, nitroTypePaths, compatTypePaths)
    for (const [source, path] of Object.entries(await autoImports.getSourceTypePaths())) {
      opts.tsConfig.compilerOptions.paths[source] ??= path
      opts.serverTsConfig.compilerOptions.paths[source] ??= path
    }
    opts.sharedTsConfig.compilerOptions ||= {}
    opts.sharedTsConfig.compilerOptions.paths ||= {}
    Object.assign(opts.sharedTsConfig.compilerOptions.paths, nitroTypePaths)
    opts.nodeTsConfig.compilerOptions ||= {}
    opts.nodeTsConfig.compilerOptions.paths ||= {}
    Object.assign(opts.nodeTsConfig.compilerOptions.paths, nitroNodeTypePaths)

    // Exclude nitro output dir from typescript
    opts.tsConfig.exclude ||= []
    opts.tsConfig.exclude.push(relative(typesDir, resolve(nuxt.options.rootDir, nitro.options.output.dir)))

    opts.serverTsConfig.exclude ||= []
    opts.serverTsConfig.exclude.push(relative(typesDir, resolve(nuxt.options.rootDir, nitro.options.output.dir)))

    opts.serverReferences.push({ path: resolve(typesDir, 'types/nitro-nuxt.d.ts') })

    // only the aliases Nitro adds on top of `nuxt.options.alias`, which Nuxt maps itself
    opts.serverTsConfig.compilerOptions ||= {}
    opts.serverTsConfig.compilerOptions.paths ||= {}
    const serverPaths = opts.serverTsConfig.compilerOptions.paths
    const moduleSearchPaths = nuxt.options.modulesDir.map(d => pathToFileURL(withTrailingSlash(d)))
    const resolveExtensions = [...nuxt.options.extensions, '.d.ts', '.d.mts', '.d.cts']
    const statSafe = (path: string) => {
      try {
        return statSync(path, { throwIfNoEntry: false })
      } catch {
        return undefined
      }
    }
    for (const alias in nitro.options.alias) {
      if (alias in nuxt.options.alias || alias in serverPaths) { continue }
      if (excludedServerAlias.some(pattern => typeof pattern === 'string' ? alias === pattern : pattern.test(alias))) { continue }

      const target = nitro.options.alias[alias]!
      let absolutePath = resolve(typesDir, target)
      let stats = statSafe(absolutePath)
      if (!stats) {
        const resolvedModule = resolveModulePath(target, {
          try: true,
          from: moduleSearchPaths,
          extensions: resolveExtensions,
        })
        if (resolvedModule) {
          absolutePath = resolvedModule
          stats = statSafe(resolvedModule)
        }
      }

      // left absolute: Nuxt relativises and strips the extension when it writes the config
      serverPaths[alias] = [absolutePath]
      if (target.endsWith('/') || stats?.isDirectory()) {
        serverPaths[`${alias}/*`] = [`${absolutePath}/*`]
      }
    }
    compat.prepareServerTypes(serverPaths, opts.serverReferences)

    // the renderers import these app modules directly, so they resolve in the server program even
    // though `#app` as a whole does not
    const appDir = nuxt.options.alias['#app']
    if (appDir) {
      serverPaths['#app/island-hash'] ||= [resolve(appDir, 'island-hash')]
      serverPaths['#app/island-props'] ||= [resolve(appDir, 'island-props')]
      serverPaths['#app/internal/*'] ||= [resolve(appDir, 'internal/*'), resolve(appDir, 'internal/*.d.mts')]
    }

    // the generated route types import the request-shape extractors by package name, which neither
    // program can resolve on its own: this package is a dependency of `nuxt`, not of the project
    opts.tsConfig.compilerOptions ||= {}
    opts.tsConfig.compilerOptions.paths ||= {}
    opts.tsConfig.compilerOptions.paths[REQUEST_TYPES_MODULE] = [resolve(distDir, 'request-types')]
    serverPaths[REQUEST_TYPES_MODULE] = [resolve(distDir, 'request-types')]

    // ensure aliases shared between nuxt + nitro are included in shared tsconfig
    opts.sharedTsConfig.compilerOptions ||= {}
    opts.sharedTsConfig.compilerOptions.paths ||= {}
    for (const key in nuxt.options.alias) {
      if (nitro.options.alias[key] && nitro.options.alias[key] === nuxt.options.alias[key]) {
        const dirKey = join(key, '*')
        if (opts.tsConfig.compilerOptions?.paths[key]) {
          opts.sharedTsConfig.compilerOptions.paths[key] = opts.tsConfig.compilerOptions.paths[key]
        }
        if (opts.tsConfig.compilerOptions?.paths[dirKey]) {
          opts.sharedTsConfig.compilerOptions.paths[dirKey] = opts.tsConfig.compilerOptions.paths[dirKey]
        }
      }
    }
  })

  if (nitro.options.static) {
    nitro.hooks.hook('prerender:routes', (routes) => {
      for (const route of ['/200.html', '/404.html']) {
        routes.add(route)
      }
      for (const status of errorPages) {
        routes.add(`/${status}.html`)
      }
      if (clientOnlyApp) {
        if (routes.has('/') && canPrerenderRoot(nitro)) {
          routes.delete('/index.html')
        } else {
          routes.add('/index.html')
        }
      }
    })
  }

  if (viteEnvironment) {
    setupNitroViteEnvironment(nuxt, nitro, serverRuntime)
  } else {
    const { setupLegacyDevAndBuild } = await import('./legacy.ts')
    setupLegacyDevAndBuild(nuxt, nitro)
  }
}

/** The `$env.<name>` and `$<name>` objects Nitro merges over the config it is given. */
function environmentOverrides (config: NitroConfig): NitroConfig[] {
  const env = (config as { $env?: Record<string, unknown> }).$env || {}
  return [
    ...Object.values(env),
    ...Object.entries(config).filter(([key]) => key.startsWith('$') && key !== '$meta').map(([, value]) => value),
  ].filter((value): value is NitroConfig => !!value && typeof value === 'object' && !Array.isArray(value))
}

function canPrerenderRoot (nitro: Nitro): boolean {
  const ignored = nitro.options.prerender.ignore?.some((pattern) => {
    if (typeof pattern === 'function') { return pattern('/') === true }
    if (typeof pattern === 'string') { return /[*:]/.test(pattern) ? routeToRegExp(pattern).test('/') : '/'.startsWith(pattern) }
    return new RegExp(pattern.source, pattern.flags).test('/')
  })
  if (ignored) { return false }
  const router = createRou3Router<NormalizedRouteRules>()
  for (const [route, rules] of Object.entries(nitro.options.routeRules)) {
    addRou3Route(router, undefined, route, rules)
  }
  return defu({} as NormalizedRouteRules, ...findAllRoutes(router, undefined, '/').map(match => match.data).reverse()).prerender !== false
}

/** Resolves a dependency of the app builder, so Nitro shares its copy rather than installing another. */
function resolveAppBuilderDependency (nuxt: Nuxt, id: string): string | undefined {
  if (typeof nuxt.options.builder !== 'string') {
    return
  }
  const builderPath = resolveModulePath(nuxt.options.builder, {
    from: [...nuxt.options.modulesDir.map(dir => pathToFileURL(withTrailingSlash(dir))), import.meta.url],
    try: true,
  })
  return builderPath && resolveModulePath(id, { from: builderPath, try: true })
}

function getDevHandlerAllowedHosts (nuxt: Nuxt): ReadonlySet<string> | true {
  return toDevAllowedHosts(resolveAllowedHosts(nuxt.options))
}

/**
 * Compile page route patterns (or patterns mapped to the data a match returns) into a
 * static matcher expression, so the renderer needs no runtime router construction.
 * Lookups are case-folded unless `fold` is `false`.
 */
function compilePageMatcher (patterns: string[] | Record<string, unknown>, fold = true): string {
  const entries = Array.isArray(patterns) ? patterns.map(pattern => [pattern, 1] as const) : Object.entries(patterns)
  if (!entries.length) {
    return 'undefined'
  }
  const router = createRou3Router()
  for (const [pattern, data] of entries) {
    addRou3Route(router, '', pattern, data)
  }
  // lookups are decoded, while rou3 matches the encoded form of the patterns
  const lookup = fold ? `const foldRouteCase = ${foldRouteCase.toString()};return (method, path) => match(method, encodeRoutePath(foldRouteCase(path)))` : 'return (method, path) => match(method, encodeRoutePath(path))'
  return `/* @__PURE__ */ (() => {const encodeRoutePath = ${encodeRoutePath.toString()};const match = ${compileRouterToString(router)};${lookup}})()`
}

const ROU3_PARAM_KEY_RE = /^:_\d+$/

/**
 * Splits a rou3 node key, in which `:_<n>` marks a single matched segment and `**` the remaining
 * ones, into the segments Nuxt emits types from. Consecutive static parts are kept together so
 * the generated tree stays shallow.
 */
function toRouteSegments (nodeKey: string): ServerRouteSegment[] {
  const segments: ServerRouteSegment[] = []
  let staticValue = ''

  for (const part of nodeKey.split('/')) {
    if (!part) { continue }
    const dynamic = ROU3_PARAM_KEY_RE.test(part)
    if (!dynamic && part !== '**') {
      staticValue += `/${part}`
      continue
    }
    if (staticValue) {
      segments.push({ type: 'static', value: staticValue })
      staticValue = ''
    }
    segments.push(dynamic ? { type: 'dynamic' } : { type: 'wildcard' })
  }

  if (staticValue) {
    segments.push({ type: 'static', value: staticValue })
  }

  return segments.length ? segments : [{ type: 'static', value: '/' }]
}

async function resolveNitroTypePaths (packages: string[], options?: { entry?: boolean }): Promise<Record<string, [string]>> {
  const ownDir = fileURLToPath(new URL('.', import.meta.url))
  const nitroPackageJson = resolveModulePath('nitro/package.json', { from: import.meta.url, try: true })
  const searchPaths = nitroPackageJson ? [dirname(nitroPackageJson), ownDir] : [ownDir]
  const resolved = await resolveTypePaths(packages, searchPaths, options)
  return Object.fromEntries(resolved.map(([pkg, path]) => [pkg, [path]]))
}

const IMPOUND_PROXY_ID_RE = /^\0impound:proxy$/
const INDEX_RELATIVE_SPECIFIER_RE = /(?:^|[\\/])\.\.?[\\/]?$/

function createServerImportProtectionIdFilter (matchers: Array<{ patterns: Array<[string | RegExp | ((...args: any[]) => any), ...unknown[]]> }>): RegExp | undefined {
  const parts: RegExp[] = [IMPOUND_PROXY_ID_RE, INDEX_RELATIVE_SPECIFIER_RE]
  for (const matcher of matchers) {
    for (const [pattern] of matcher.patterns) {
      if (typeof pattern === 'function') {
        return undefined
      }
      if (typeof pattern === 'string') {
        parts.push(new RegExp(`^${escapeRE(pattern)}$`))
        continue
      }
      const src = pattern.source
      if (src.startsWith('^') && !src.startsWith('^#') && !src.startsWith('^(nuxt') && !src.startsWith('^nuxt')) {
        const tail = src.replace(/^\^/, '').replace(/\$$/, '')
        if (tail.includes('nuxt\\.config')) {
          parts.push(/nuxt\.config/, pattern)
        } else if (tail.includes('(api|routes|middleware|plugins)')) {
          parts.push(/(?:^|[\\/])(?:api|routes|middleware|plugins)(?:[\\/]|$)/, pattern)
        } else {
          const cleanPath = tail.replace(/\\x([0-9a-f]{2})|\\(.)/gi, (_, hex: string | undefined, ch: string) =>
            hex ? String.fromCharCode(Number.parseInt(hex, 16)) : ch,
          )
          const base = cleanPath.split(/[\\/]/).filter(Boolean).pop()?.replace(/\.[^.]+$/, '')
          if (!base) {
            return undefined
          }
          parts.push(new RegExp(`(?:^|[\\\\/])${escapeRE(base)}(?:\\.[^\\\\/?]+)?(?:\\?.*)?$`), pattern)
        }
      } else {
        parts.push(pattern)
      }
    }
  }
  return new RegExp(parts.map(r => `(?:${r.source})`).join('|'))
}
