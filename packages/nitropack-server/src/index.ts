import { fileURLToPath, pathToFileURL } from 'node:url'
import { existsSync, promises as fsp, mkdirSync, writeFileSync } from 'node:fs'
import { cpus } from 'node:os'
import { mkdir, readFile, writeFile } from 'node:fs/promises'
import { randomBytes, randomUUID } from 'node:crypto'
import process from 'node:process'
import type { Nuxt, NuxtOptions, ServerRouteSegment } from '@nuxt/schema'
import { addRoute, createRouter as createRou3Router, routeNodeKeys } from 'rou3'
import { compileRouterToString } from 'rou3/compiler'
import { dirname, isAbsolute, join, normalize, relative, resolve } from 'pathe'
import { joinURL, withTrailingSlash, withoutTrailingSlash } from 'ufo'
import type { Plugin } from 'rollup'
import nuxtPkg from 'nuxt/package.json' with { type: 'json' }
import { resolveDevAllowedHosts } from 'nuxt/internal/dev-error'
import { build, copyPublicAssets, createDevServer, createNitro, prepare, prerender, writeTypes } from 'nitropack'
import type { Nitro, NitroOptions as NitroBuilderOptions, NitroConfig, NitroRouteRules } from 'nitropack/types'
import { addPlugin, addTemplate, addTypeTemplate, addVitePlugin, ensureDependencyInstalled, getAddDependencyCommand, getDirectory, getLayerDirectories, logger, resolveAlias, resolveIgnorePatterns, resolveNuxtModule, resolveTypePaths } from '@nuxt/kit'
import { MAY_CONTAIN_DECORATOR_RE, assertSupportedRouteRuleKey, bundlerDiagnostics, getServerRuntime, getVueFeatureFlags, hasDecoratorSyntax, isWithinDir, reportNitroPrerender, resolveNitroDeployCommand, resolveSpaLoadingTemplate, resolveSpaLoadingTemplatePath, routeToHrefMatches, setServerBuild, startBuildEnvironment, wrapNitroVirtualTemplates } from '@nuxt/kit/internal'
import escapeRE from 'escape-string-regexp'
import { defu } from 'defu'
import { defineEventHandler, dynamicEventHandler, handleCors, setHeader, setResponseStatus } from 'h3'
import { isWindows } from 'std-env'
import { ImpoundPlugin } from 'impound'
import { resolveModulePath } from 'exsolve'
import { runtimeDependencies } from 'nitropack/runtime/meta'

import nitroBuilder from '../package.json' with { type: 'json' }
import { distDir, getLayerNodeModulesExcludePattern, isNuxtDistId, linkStaticDist, relativeWithDot, resolveNitroCommand, timePluginHooks, toArray, toFsDriverIgnorePatterns, toTranspileNoExternal } from './utils.ts'
import { setupAppManifest, setupPayloadRouteRules } from './app-manifest.ts'
import { failOnPrerenderErrors } from './prerender.ts'
import { LOOPBACK_HOSTS, isLocalDevRequest, isLoopbackPeer, vouchForLoopbackPeer } from './dev-request.ts'
import { DEV_PEER_TOKEN_ENV } from 'nuxt/internal/dev/peer'
// TODO: figure out a good way to share this
import { createImportProtectionPatterns } from '../../nuxt/src/core/plugins/import-protection.ts'
import { createNormalizedRouteRulesRouter, normalizeAppMiddlewareRules, normalizeRouteRulePath, resolveRouteRules } from '../../nuxt/src/core/utils/route-rules.ts'
import { foldRouteCase } from '../../nuxt/src/core/utils/index.ts'
import { isIslandsV2 } from '../../nuxt/src/islands-v2/options.ts'
import { ROUTE_RULES_ID, getRouteRulesModule, unifyDynamicRouteRuleSegments } from './route-rules.ts'
import { nitroBuildDiagnostics } from './diagnostics.ts'
import { APP_CONFIG_SCHEMA_ID, RUNTIME_CONFIG_CONSTANTS_ID, RUNTIME_CONFIG_SCHEMA_ID, getAppConfigSchemaModule, getRuntimeConfigConstantsModule, getRuntimeConfigSchemaModule, runtimeConfigPlugin, thinRuntimeConfigPlugin, usesRuntimeConfigSchema } from './runtime-config.ts'
import { addDevServerHandlers, collectServerRegistrations, toPortableDevHandlers } from './registrations.ts'
import { nitroInternalApiTemplate, nitroSchemaTemplate } from './templates.ts'
import { setupVuePackage } from './vue-package.ts'
import { createModuleRuntimeFilter, setupModuleRuntimeImports } from './module-imports.ts'
import { resolveNitroRuntimeConfig, resolveNitroTracingChannel } from './options.ts'
// Re-export a type from the augment module rather than a bare `import './augments.ts'`
// side-effect import to work around bug in oxc's dts emitter which drops side-effect-only imports
export type { NuxtTracingChannelOptions } from './augments.ts'

/** Subpath the request-shape extractors are imported from in generated declarations. */
const REQUEST_TYPES_MODULE = '@nuxt/nitropack-server/request-types'

const UNHEAD_IMPORT_RE = /^unhead(?:\/|$)/
const GLOB_SPECIAL_CHARS_RE = /[\\*?[\]{}()!+@|]/g

const errorChannelHandler = resolve(distDir, 'runtime/handlers/error-channel')

const h3Presets = [
  {
    from: 'h3',
    imports: [
      'H3Event',
      'H3Error',
    ],
  },
  {
    from: 'h3',
    type: true,
    imports: [
      'EventHandler',
      'EventHandlerRequest',
      'EventHandlerResponse',
      'EventHandlerObject',
      'H3EventContext',
    ],
  },
]

const logLevelMapReverse = {
  silent: 0,
  info: 3,
  verbose: 3,
} satisfies Record<NuxtOptions['logLevel'], NitroConfig['logLevel']>

export async function bundle (nuxt: Nuxt & { _nitro?: Nitro }): Promise<void> {
  // Resolve config
  // status codes whose error page is server-rendered at build time
  const errorPageOption = nuxt.options.experimental.prerenderErrorPages
  const errorPages = errorPageOption === true ? [404] : errorPageOption || []
  const layerDirs = getLayerDirectories(nuxt)
  const excludePattern = [getLayerNodeModulesExcludePattern(layerDirs.map(dirs => dirs.root))]

  const layerPublicAssetsDirs: Array<{ dir: string }> = []
  for (const dirs of layerDirs) {
    if (existsSync(dirs.public)) {
      layerPublicAssetsDirs.push({ dir: dirs.public })
    }
  }

  const rootDirWithSlash = withTrailingSlash(nuxt.options.rootDir)

  const moduleEntryPaths: string[] = []
  for (const m of nuxt.options._installedModules) {
    const path = m.meta?.rawPath || m.entryPath
    if (path) {
      moduleEntryPaths.push(getDirectory(path))
    }
  }

  const modules = await resolveNuxtModule(rootDirWithSlash, moduleEntryPaths)

  addTemplate(nitroSchemaTemplate)
  addTypeTemplate(nitroInternalApiTemplate, { nuxt: true, nitro: true })

  const importDirs = new Set<string>()
  if (nuxt.options.nitro.imports !== false && nuxt.options.imports.scan !== false) {
    for (const layer of nuxt.options._layers) {
      // Layer disabled scanning for itself
      if (layer.config?.imports?.scan === false) {
        continue
      }

      importDirs.add(resolve(layer.config.rootDir, layer.config.dir?.shared ?? 'shared', 'utils'))
      importDirs.add(resolve(layer.config.rootDir, layer.config.dir?.shared ?? 'shared', 'types'))
      importDirs.add(resolve(layer.config.serverDir ?? resolve(layer.config.rootDir, 'server'), 'types'))
    }
  }

  // The scanned directories are collected in layer order (the project first) and unimport
  // keeps the last of two same-named imports, so a layer's util would shadow the project's.
  // Scanning the layers in reverse leaves the project last, which is the precedence the
  // handlers scanned from the same layers already have. A directory belonging to no layer
  // keeps the lowest precedence.
  nuxt.hook('nitro:init', (nitro) => {
    const dirs = nitro.options.imports === false ? undefined : nitro.options.imports.dirs
    if (!dirs?.length) { return }
    const layers = nuxt.options._layers
    const layerRoots = layers
      .map((layer, index) => [withTrailingSlash(layer.config.rootDir), index] as const)
      .sort(([a], [b]) => b.length - a.length)
    const layerOf = (dir: string | { glob: string }) => {
      const path = withTrailingSlash(typeof dir === 'string' ? dir : dir.glob)
      return layerRoots.find(([rootWithSlash]) => path.startsWith(rootWithSlash))?.[1] ?? layers.length
    }
    dirs.sort((a, b) => layerOf(b) - layerOf(a))
  })

  // Resolve aliases in user-provided input - so `~~/server/test` will work
  nuxt.options.nitro.plugins ||= []
  nuxt.options.nitro.plugins = nuxt.options.nitro.plugins.map(plugin => plugin ? resolveAlias(plugin, nuxt.options.alias) : plugin)
  nuxt.options.nitro.plugins.unshift(resolve(distDir, 'runtime/plugins/route-rules'))

  for (const asset of [...nuxt.options.nitro.publicAssets || [], ...nuxt.options.nitro.serverAssets || []]) {
    if (asset?.dir) {
      asset.dir = resolveAlias(asset.dir, nuxt.options.alias)
    }
  }

  // nitropack v2 resolves asset dirs against `srcDir`, which Nuxt sets to `serverDir`, so a
  // `public/video` written against the project root would silently resolve to `server/public/video`
  const nitroSrcDir = resolve(nuxt.options.rootDir, nuxt.options.srcDir, nuxt.options.nitro.srcDir || nuxt.options.serverDir)
  for (const asset of [...nuxt.options.nitro.publicAssets || [], ...nuxt.options.nitro.serverAssets || []]) {
    if (!asset?.dir || isAbsolute(asset.dir)) {
      continue
    }
    if (!existsSync(resolve(nitroSrcDir, asset.dir))) {
      const rootRelative = resolve(nuxt.options.rootDir, asset.dir)
      if (existsSync(rootRelative)) {
        asset.dir = rootRelative
      }
    }
  }

  if (nuxt.options.dev) {
    let reportFs: { allow: string[], deny: string[], strict?: boolean | 'extended' } | undefined
    let viteAllowedHosts: string[] | true | undefined
    nuxt.hook('vite:serverCreated', (server) => {
      const { allow, deny, strict } = server.config.server.fs
      // the dev server is denied nitro's dev output, which reports read to map server frames
      const serverDir = nuxt._nitro?.options.output.serverDir
      const outputPattern = serverDir && `${serverDir.replace(GLOB_SPECIAL_CHARS_RE, '\\$&')}/**`
      reportFs = { allow, deny: deny.filter(pattern => pattern !== outputPattern), strict }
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
        `export const allowedHosts = ${JSON.stringify(resolveDevAllowedHosts(nuxt.options, viteAllowedHosts))};`,
      ].join('\n'),
    })
    nuxt.options.nitro.externals = defu(nuxt.options.nitro.externals, {
      inline: [/#internal\/dev-server-logs-options/],
    })
    addPlugin({ src: resolve(nuxt.options.appDir, 'plugins/dev-error-overlay.client'), _skipTypes: true })
    if (nuxt.options._appConfigSchemas?.length) {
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

  // islands need a server renderer, so a client-only app is switched to `ssr: true` with a
  // blanket `ssr: false` route rule; remember the original setting for static output decisions
  const clientOnlyApp = !nuxt.options.ssr

  const builtInRouteRuleKeys = new Set<string>()

  const islandHandlerPath = JSON.stringify(resolve(distDir, 'runtime/handlers/island'))
  const h3Path = JSON.stringify(resolve(distDir, 'h3'))
  // The page renderer resolves this specifier whether or not islands are enabled.
  nuxt.options.nitro.virtual ||= {}
  nuxt.options.nitro.virtual['#internal/nuxt/island-renderer.mjs'] = () => {
    // sync conditions with /packages/nuxt/src/core/templates.ts#L539
    if (nuxt.options.experimental.componentIslands && (nuxt.options.dev || nuxt.options.experimental.componentIslands !== 'auto' || nuxt.apps.default?.pages?.some(p => p.mode === 'server') || nuxt.apps.default?.components?.some(c => c.mode === 'server' && !nuxt.apps.default?.components.some(other => other.pascalName === c.pascalName && other.mode === 'client')))) {
      // Only islands v2 renders islands in process.
      return isIslandsV2(nuxt.options)
        ? `export { default, renderIslandInProcess } from ${islandHandlerPath}`
        : `export { default } from ${islandHandlerPath}\nexport const renderIslandInProcess = undefined`
    }
    return `import { defineEventHandler } from ${h3Path}; export default defineEventHandler(() => {}); export const renderIslandInProcess = undefined`
  }

  if (nuxt.options.experimental.componentIslands) {
    nuxt.options.serverHandlers.push({
      route: '/__nuxt_island/**',
      handler: '#internal/nuxt/island-renderer.mjs',
    })

    if (clientOnlyApp && nuxt.options.experimental.componentIslands !== 'auto') {
      nuxt.options.ssr = true
      nuxt.options.routeRules ||= {}
      nuxt.options.routeRules['/**'] = defu(nuxt.options.routeRules['/**'], { ssr: false })
      builtInRouteRuleKeys.add('/**')
    }
  }

  const mockProxy = resolveModulePath('mocked-exports/proxy', { from: import.meta.url })
  const typesDir = nuxt.options.typesDir || nuxt.options.buildDir

  // nitro resolves the paths in `tsconfig.server.json` against its build directory, so a build into
  // another `buildDir` writes it there rather than overwriting the one the project references
  const typesServerTsConfigPath = join(typesDir, 'tsconfig.server.json')
  const serverTsConfigPath = !nuxt.options._prepare && !nuxt.options.dev && typesDir !== nuxt.options.buildDir && existsSync(typesServerTsConfigPath)
    ? join(nuxt.options.buildDir, 'tsconfig.server.json')
    : typesServerTsConfigPath

  // pin to h3 v1 to prevent pulling in h3 v2 as a dependency of the nitro server
  const h3Entry = resolveModulePath('h3', { from: import.meta.url })
  const h3PackageJson = resolveModulePath('h3/package.json', { from: import.meta.url })

  // `nuxt.options.nitro.typescript.tsConfig` is a portal onto `typescript.serverTsConfig`,
  // so this baseline sits under whichever of the two the user set. `types`, `paths` and
  // `noEmit` are managed per-context and are not propagated from the global config.
  const globalCompilerOptions = { ...nuxt.options.typescript?.tsConfig?.compilerOptions }
  delete globalCompilerOptions.types
  delete globalCompilerOptions.paths
  delete globalCompilerOptions.noEmit

  const globalTypescriptDefaults: NitroConfig = {
    typescript: {
      tsConfig: { compilerOptions: globalCompilerOptions },
    },
  }

  // TODO: remove the Nitro virtual template context fallback before Nuxt 5 is released
  wrapNitroVirtualTemplates(nuxt, nuxt.options.nitro.virtual)

  const builtInRuntimeDir = withTrailingSlash(resolve(distDir, 'runtime'))
  const PAGE_ONLY_ROUTE_RULES = new Set(['ssr', 'streaming', 'appLayout', 'appMiddleware', 'noScripts', 'prerender'])
  const isBuiltInServerPath = (path: string | undefined) => !!path && (isWithinDir(path, builtInRuntimeDir) || path === '#internal/nuxt/island-renderer.mjs')
  const routeCouldMatchIsland = (route: string | undefined, baseURL: string, fold: boolean) => {
    if (!route || route === '/' || route === '/**' || route === '/*') { return true }
    const folded = normalizeRouteRulePath(route, fold)
    const base = baseURL && baseURL !== '/' ? withoutTrailingSlash(normalizeRouteRulePath(baseURL, fold)) : ''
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
      const runtimePayloadExtraction = !!nuxt.options.experimental.payloadExtraction && Object.values(nitro.options.routeRules).some(r => r.isr || r.cache)
      // `href_matches` patterns (URLPattern syntax) for routes served under a
      // `noScripts` route rule, so scripted documents can speculatively
      // prefetch/prerender the full-page navigation the client router forces
      // to them.
      const noScriptsPatterns = [...new Set(Object.entries(nitro.options.routeRules)
        .filter(([_route, rules]) => rules.noScripts)
        .map(([route]) => routeToHrefMatches(route, { wildcard: 'segment' })))]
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
      const spaPageSources = !nuxt.options.ssr || Object.values(nitro.options.routeRules).some(r => r.ssr === false)
        ? (nitro.options as { _spaPageSources?: Record<string, string[]> })._spaPageSources ?? {}
        : {}
      const hasServerIslandRules = (rules: Record<string, unknown>) =>
        Object.entries(rules).some(([key, value]) => !key.startsWith('_') && !PAGE_ONLY_ROUTE_RULES.has(key) && value !== undefined && value !== false)
      const fold = !nuxt.options.router.options.sensitive
      const baseURL = nuxt.options.app.baseURL || '/'
      const islandRuleRoutes = Object.entries(nitro.options.routeRules).map(([route, data]) => ({ route, method: '', data }))
      const islandRules = resolveRouteRules<NitroRouteRules>(createNormalizedRouteRulesRouter(islandRuleRoutes, '', fold), '/__nuxt_island/_.json', fold) as Record<string, unknown>
      const hasIslandRouteRules = hasServerIslandRules(islandRules)
        || islandRuleRoutes.some(r => routeCouldMatchIsland(r.route, baseURL, fold) && hasServerIslandRules(r.data as Record<string, unknown>))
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
        NUXT_RUNTIME_PAYLOAD_EXTRACTION: String(runtimePayloadExtraction),
        spaTemplate: JSON.stringify(await resolveSpaLoadingTemplate(nuxt)),
        componentIslands: '_componentIslands',
        componentIslandsActive: '_componentIslandsActive',
        islandTeleports: '_islandTeleports',
        islandInProcess: String(isIslandsV2(nuxt.options) && !hasIslandRouteRules && !hasIslandHandlerOrMiddleware && !hasUserNitroPlugins),
      }
    },
  }, nuxt)

  const builtInRouteRules: NitroConfig['routeRules'] = {
    ...(typeof nuxt.options.experimental.ssrStreaming === 'object' && nuxt.options.experimental.ssrStreaming.enabled
      ? { '/**': { streaming: true } }
      : {}),
    '/__nuxt_error': { cache: false },
  }
  for (const key in builtInRouteRules) {
    builtInRouteRuleKeys.add(key)
  }

  const nitroConfig: NitroConfig = defu(nuxt.options.nitro, globalTypescriptDefaults, {
    debug: nuxt.options.debug ? nuxt.options.debug.nitro as boolean : false,
    rootDir: nuxt.options.rootDir,
    workspaceDir: nuxt.options.workspaceDir,
    srcDir: nuxt.options.serverDir,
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
    },
    imports: {
      autoImport: nuxt.options.imports.autoImport,
      dirs: [...importDirs],
      imports: [
        {
          as: '__buildAssetsURL',
          name: 'buildAssetsURL',
          from: resolve(distDir, 'runtime/utils/paths'),
        },
        {
          as: '__publicAssetsURL',
          name: 'publicAssetsURL',
          from: resolve(distDir, 'runtime/utils/paths'),
        },
        {
          // TODO: Remove after https://github.com/nitrojs/nitro/issues/1049
          as: 'defineAppConfig',
          name: 'defineAppConfig',
          from: resolve(distDir, 'runtime/utils/config'),
          priority: -1,
        },
      ],
      presets: nuxt.options.experimental.nitroAutoImports ? [...h3Presets] : [],
      exclude: [...excludePattern, /[\\/]\.git[\\/]/],
    },
    esbuild: {
      options: { exclude: excludePattern },
    },
    analyze: !nuxt.options.test && nuxt.options.build.analyze && ((nuxt.options.build.analyze as unknown) === true || nuxt.options.build.analyze.enabled)
      ? {
          template: 'treemap',
          projectRoot: nuxt.options.rootDir,
          filename: join(nuxt.options.analyzeDir, '{name}.html'),
        }
      : false,
    scanDirs: layerDirs.map(dirs => dirs.server),
    renderer: resolve(distDir, 'runtime/handlers/renderer'),
    nodeModulesDirs: nuxt.options.modulesDir,
    baseURL: nuxt.options.app.baseURL.startsWith('./') ? nuxt.options.app.baseURL.slice(1) : nuxt.options.app.baseURL,
    virtual: {
      '#internal/nuxt.config.mjs': () => nuxt.vfs['#build/nuxt.config.mjs'] || '',
      '#internal/nuxt/app-config': () => nuxt.vfs['#build/app.config.mjs']?.replace(/\/\*\* client \*\*\/[\s\S]*\/\*\* client-end \*\*\//, '') || '',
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
    routeRules: builtInRouteRules,
    typescript: {
      strict: true,
      generateTsConfig: true,
      tsconfigPath: serverTsConfigPath,
      tsConfig: {
        compilerOptions: {
          lib: ['esnext', 'webworker', 'dom.iterable'],
          skipLibCheck: true,
          noUncheckedIndexedAccess: true,
          allowArbitraryExtensions: true,
          // Workspace `nuxt`/`@nuxt/schema` resolve to source `.ts` via their dev
          // exports, so the generated server project must permit `.ts` import
          // specifiers when type-checking against that source.
          allowImportingTsExtensions: true,
          tsBuildInfoFile: './cache/typecheck/tsconfig.server.tsbuildinfo',
        },
        include: [
          join(typesDir, 'types/nitro-nuxt.d.ts'),
          ...modules.flatMap((m) => {
            const moduleDir = relativeWithDot(typesDir, m)
            return [
              join(moduleDir, 'runtime/server'),
              join(moduleDir, 'dist/runtime/server'),
            ]
          }),
          ...layerDirs.map(dirs => relativeWithDot(typesDir, join(dirs.server, '**/*'))),
          ...layerDirs.map(dirs => relativeWithDot(typesDir, join(dirs.shared, '**/*.d.ts'))),
        ],
        exclude: [
          ...nuxt.options.modulesDir.map(m => relativeWithDot(typesDir, m)),
          relativeWithDot(typesDir, resolve(nuxt.options.rootDir, 'dist')),
        ],
      },
    },
    publicAssets: [
      nuxt.options.dev
        ? { dir: resolve(nuxt.options.buildDir, 'dist/client') }
        : {
            dir: join(nuxt.options.buildDir, 'dist/client', nuxt.options.app.buildAssetsDir),
            maxAge: 31536000 /* 1 year */,
            baseURL: nuxt.options.app.buildAssetsDir,
          },
      ...layerPublicAssetsDirs,
    ],
    prerender: {
      ignoreUnprefixedPublicAssets: true,
      failOnError: true,
      concurrency: cpus().length * 4 || 4,
      routes: ([] as string[])
        // @ts-expect-error TODO: remove in nuxt v5
        .concat(nuxt.options.generate.routes),
    },
    sourceMap: nuxt.options.sourcemap.server === 'nosource' ? true : nuxt.options.sourcemap.server,
    externals: {
      inline: [
        ...(nuxt.options.dev
          ? []
          : [
              ...nuxt.options.experimental.externalVue ? [] : ['vue', '@vue/'],
              '@nuxt/',
              nuxt.options.buildDir,
            ]),
        ...nuxt.options.build.transpile.filter((i): i is string => typeof i === 'string').map(toTranspileNoExternal),
        isNuxtDistId,
        distDir,
        // Ensure app config files have auto-imports injected even if they are pure .js files
        ...layerDirs.map(dirs => join(dirs.app, 'app.config')),
      ],
      traceInclude: [
        // force include files used in generated code from the runtime-compiler
        ...(nuxt.options.vue.runtimeCompiler && !nuxt.options.experimental.externalVue)
          ? [
              ...nuxt.options.modulesDir.reduce<string[]>((targets, path) => {
                const serverRendererPath = resolve(path, 'vue/server-renderer/index.js')
                if (existsSync(serverRendererPath)) { targets.push(serverRendererPath) }
                return targets
              }, []),
            ]
          : [],
      ],
    },
    alias: {
      // Vue 3 mocks
      ...nuxt.options.vue.runtimeCompiler || nuxt.options.experimental.externalVue
        ? {}
        : {
            'estree-walker': mockProxy,
            '@babel/parser': mockProxy,
            '@vue/compiler-core': mockProxy,
            '@vue/compiler-dom': mockProxy,
            '@vue/compiler-ssr': mockProxy,
          },
      '@vue/devtools-api': resolveModulePath('vue-devtools-stub', { from: import.meta.url }),

      'h3': h3Entry,
      'h3/package.json': h3PackageJson,

      // Nuxt aliases
      ...nuxt.options.alias,

      // Paths
      '#internal/nuxt/paths': resolve(distDir, 'runtime/utils/paths'),
    },
    replace: {
      ...Object.fromEntries(Object.entries(getVueFeatureFlags(nuxt)).map(([flag, value]) => [flag, String(value)])),
      'import.meta.test': String(!!nuxt.options.test),
    },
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

  if (nuxt.options.sourcemap.server === 'nosource') {
    nitroConfig.rollupConfig!.output!.sourcemapExcludeSources ??= true
  }

  // TODO: _remove_ useAppConfig auto import when this is disabled in nuxt v4
  // eslint-disable-next-line @typescript-eslint/no-deprecated
  if (nuxt.options.experimental.serverAppConfig === true && nitroConfig.imports) {
    nitroConfig.imports.imports ||= []
    nitroConfig.imports.imports.push({
      name: 'useAppConfig',
      from: resolve(distDir, 'runtime/utils/app-config'),
      // nitropack v2 auto-imports its own `useAppConfig`; outrank it so the server program
      // resolves a single `useAppConfig` (Nuxt's) instead of merging both to `never`
      priority: 20,
    })
  }

  // add error handler
  if (!nitroConfig.errorHandler && (nuxt.options.dev || !nuxt.options.experimental.noVueServer)) {
    nitroConfig.errorHandler = resolve(distDir, 'runtime/handlers/error')
  }

  // Resolve user-provided paths
  nitroConfig.srcDir = resolve(nuxt.options.rootDir, nuxt.options.srcDir, nitroConfig.srcDir!)
  nitroConfig.ignore ||= []
  nitroConfig.ignore.push(
    ...resolveIgnorePatterns(nitroConfig.srcDir),
    `!${join(nuxt.options.buildDir, 'dist/client', nuxt.options.app.buildAssetsDir, '**/*')}`,
  )

  // only the runtime matchers need unified names; presets and modules read the keys as written
  nuxt.hook('nitro:init', unifyRuntimeRouteRules)

  if (nuxt.options.experimental.payloadExtraction) {
    setupPayloadRouteRules(nuxt)
  }

  if (nuxt.options.experimental.appManifest) {
    setupAppManifest(nuxt, nitroConfig, { baseURL: nuxt.options.app.baseURL, typesDir })
  } else {
    // stub alias to allow vite to resolve import
    nuxt.options.alias['#app-manifest'] = mockProxy
  }

  // the modules the SSR renderer imports, whose bodies only the build knows
  for (const [specifier, module] of Object.entries(serverRuntime.modules)) {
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
  nitroConfig.rollupConfig!.plugins!.push(ImpoundPlugin.rollup({
    cwd: nuxt.options.rootDir,
    trace,
    matchers: [
      {
        include: sharedPatterns,
        patterns: createImportProtectionPatterns(nuxt, { context: 'shared' as const }),
      },
      {
        patterns: createImportProtectionPatterns(nuxt, { context: 'nitro-app' as const }),
        exclude: [/node_modules[\\/]nitro(?:pack)?(?:-nightly)?[\\/]|(packages|@nuxt)[\\/]nitropack-server(?:-nightly)?[\\/](src|dist)[\\/]runtime[\\/]/, ...sharedPatterns],
      },
    ],
  }))

  nitroConfig.virtual![RUNTIME_CONFIG_CONSTANTS_ID] = () => getRuntimeConfigConstantsModule(nuxt)
  if (usesRuntimeConfigSchema(nuxt)) {
    nitroConfig.plugins!.unshift(resolve(distDir, 'runtime/plugins/runtime-config'))
    nitroConfig.rollupConfig!.plugins!.push(runtimeConfigPlugin(resolve(distDir, 'runtime/runtime-config'), { strict: !nuxt.options.dev }))
    nitroConfig.virtual![RUNTIME_CONFIG_SCHEMA_ID] = () => getRuntimeConfigSchemaModule(nuxt, nitro)
  } else {
    nitroConfig.rollupConfig!.plugins!.push(thinRuntimeConfigPlugin(resolve(distDir, 'runtime/runtime-config-thin')))
  }
  nitroConfig.virtual![ROUTE_RULES_ID] = () => getRouteRulesModule(nuxt, nitro)

  // resolve from nuxt's own dependency tree, where the bundled runtime imports unhead from
  const nuxtRuntimeImporter = join(nuxt.options.appDir, 'index.js')
  const unheadDedupePlugin: Plugin = {
    name: 'nuxt:unhead:dedupe',
    resolveId (id, importer, options) {
      if (!importer || !UNHEAD_IMPORT_RE.test(id)) { return }
      return this.resolve(id, nuxtRuntimeImporter, { ...options, skipSelf: true })
    },
  }
  nitroConfig.rollupConfig!.plugins!.push(unheadDedupePlugin)

  // Nitro serialises mount options with `JSON.stringify` for the storage its dev and
  // prerender runtimes build, so the patterns have to go through the fs driver's `ignore`
  // option rather than a `watchOptions.ignored` matcher, which does not survive that.
  const devStorageIgnore = (mountBase: string, relativeTo?: string) => toFsDriverIgnorePatterns([
    '**/node_modules',
    ...resolveIgnorePatterns(relativeTo),
  ], mountBase)
  nitroConfig.devStorage ??= {}
  nitroConfig.devStorage.root ??= {
    driver: 'fs',
    readOnly: true,
    base: nitroConfig.rootDir,
    ignore: devStorageIgnore(nitroConfig.rootDir!),
  }
  nitroConfig.devStorage.src ??= {
    driver: 'fs',
    readOnly: true,
    base: nitroConfig.srcDir,
    ignore: devStorageIgnore(nitroConfig.srcDir!, nitroConfig.srcDir),
  }

  const cacheDriverPath = join(distDir, 'runtime/utils/cache-driver.mjs')
  const cacheDriverOption = isWindows ? pathToFileURL(cacheDriverPath).href : cacheDriverPath

  // Hoist types for nitro implicit dependencies
  nuxt.options.typescript.hoist.push(
    // Nitro auto-imported/augmented dependencies
    'nitro/types',
    'nitro/runtime',
    'defu',
    'consola',
    'ofetch',
  )

  // `h3`, `crossws` and `nitropack` are not dependencies of `nuxt`, so their types are resolved
  // from this package rather than from `modulesDir`, where a package manager that does not hoist
  // may expose an unrelated version.
  const [ownTypePaths, ownNodeTypePaths] = await Promise.all([
    resolveOwnTypePaths(h3PackageJson),
    resolveOwnTypePaths(h3PackageJson, { entry: true }),
  ])
  nitroConfig.typescript!.tsConfig!.compilerOptions ||= {}
  nitroConfig.typescript!.tsConfig!.compilerOptions.paths = {
    ...nitroConfig.typescript!.tsConfig!.compilerOptions.paths,
    ...ownTypePaths,
  }

  nitroConfig.tracingChannel = resolveNitroTracingChannel(nuxt.options)

  // Extend nitro config with hook
  await nuxt.callHook('nitro:config', nitroConfig)

  nitroConfig.runtimeConfig = resolveNitroRuntimeConfig(nitroConfig.runtimeConfig)

  // after the hook, so rules and registrations contributed by modules are covered too
  for (const key in nitroConfig.routeRules) {
    assertSupportedRouteRuleKey(key, 'segment')
  }
  normalizeAppMiddlewareRules(nitroConfig.routeRules)
  collectServerRegistrations(nuxt, nitroConfig)

  if (!nuxt.options.experimental.nitroAutoImports && nitroConfig.imports) {
    await setupModuleRuntimeImports(nitroConfig, h3Presets, createModuleRuntimeFilter(modules))
  }

  if (nitroConfig.static && nuxt.options.dev) {
    nitroConfig.routeRules ||= {}
    nitroConfig.routeRules['/**'] = defu(nitroConfig.routeRules['/**'], { prerender: true })
    builtInRouteRuleKeys.add('/**')
  }

  // TODO: extract to shared utility?
  const excludedAlias = [/^@vue\/.*$/, 'vue', /vue-router/, 'vite/client', '#imports', 'vue-demi', /^#app/, '~', '@', '~~', '@@', 'h3', 'h3/package.json']
  // TODO: remove support for baseUrl in nuxt v5
  const isV5OrHigher = nuxt.options.future.compatibilityVersion >= 5
  // eslint-disable-next-line @typescript-eslint/no-deprecated
  const baseUrl = isV5OrHigher ? undefined : nitroConfig.typescript!.tsConfig!.compilerOptions?.baseUrl
  const basePath = baseUrl ? resolve(typesDir, baseUrl) : typesDir
  const aliases = nitroConfig.alias!
  const importPaths = nuxt.options.modulesDir.map(d => pathToFileURL(withTrailingSlash(d)))
  const tsConfig = nitroConfig.typescript!.tsConfig!
  tsConfig.compilerOptions ||= {}
  if (isV5OrHigher) {
    Reflect.deleteProperty(tsConfig.compilerOptions, 'baseUrl')
  }
  tsConfig.compilerOptions.paths ||= {}
  for (const _alias in aliases) {
    const alias = _alias
    if (excludedAlias.some(pattern => typeof pattern === 'string' ? alias === pattern : pattern.test(alias))) {
      continue
    }
    if (alias in tsConfig.compilerOptions.paths) {
      continue
    }

    let absolutePath = resolve(basePath, aliases[alias]!)
    let stats = await fsp.stat(absolutePath).catch(() => null /* file does not exist */)
    if (!stats) {
      const resolvedModule = resolveModulePath(aliases[alias]!, {
        try: true,
        from: importPaths,
        extensions: [...nuxt.options.extensions, '.d.ts', '.d.mts', '.d.cts'],
      })
      if (resolvedModule) {
        absolutePath = resolvedModule
        stats = await fsp.stat(resolvedModule).catch(() => null)
      }
    }

    const isDirectory = aliases[alias]!.endsWith('/') || stats?.isDirectory()
    // note - nitro will check + remove the file extension as required
    tsConfig.compilerOptions.paths[alias] = [absolutePath]
    if (isDirectory) {
      tsConfig.compilerOptions.paths[`${alias}/*`] = [`${absolutePath}/*`]
    }
  }

  // TODO: remove in future
  // `#app` itself is intentionally excluded from the server tsconfig, but
  // we need these aliases as we import them directly into the renderers
  const appDir = nuxt.options.alias['#app']
  if (appDir) {
    tsConfig.compilerOptions.paths['#app/island-hash'] ||= [resolve(appDir, 'island-hash')]
    tsConfig.compilerOptions.paths['#app/island-props'] ||= [resolve(appDir, 'island-props')]
    tsConfig.compilerOptions.paths['#app/internal/*'] ||= [resolve(appDir, 'internal/*')]
    tsConfig.compilerOptions.paths['#app/types'] ||= [resolve(appDir, 'types')]
  }
  tsConfig.compilerOptions.paths[REQUEST_TYPES_MODULE] = [resolve(distDir, 'request-types')]

  // Init nitro
  nuxt._perf?.startPhase('nitro:createNitro')
  const nitro = await createNitro(nitroConfig, {
    compatibilityDate: nuxt.options.compatibilityDate,
    dotenv: nuxt.options._loadOptions?.dotenv,
  })
  nuxt._perf?.endPhase('nitro:createNitro')

  // eslint-disable-next-line @typescript-eslint/no-deprecated
  if (nuxt.options.experimental.serverAppConfig === false && nitro.options.imports) {
    nitro.options.imports.presets ||= []
    nitro.options.imports.presets = nitro.options.imports.presets.map(preset => typeof preset === 'string' || !('imports' in preset)
      ? preset
      : ({
          ...preset,
          imports: preset.imports.filter(i => i !== 'useAppConfig'),
        }))
  }

  // For full-static output, ensure payload extraction is not disabled
  if (!clientOnlyApp && nitro.options.static && nuxt.options.experimental.payloadExtraction === false) {
    bundlerDiagnostics.NUXT_B7015()
  }

  // Trigger Nitro reload when SPA loading template changes
  const spaLoadingTemplateFilePath = await resolveSpaLoadingTemplatePath(nuxt)
  nuxt.hook('builder:watch', async (_event, relativePath) => {
    const path = resolve(nuxt.options.srcDir, relativePath)
    if (path === spaLoadingTemplateFilePath) {
      await nitro.hooks.callHook('rollup:reload')
    }
  })

  const cacheDir = resolve(nuxt.options.buildDir, 'cache/nitro/prerender')
  await fsp.rm(cacheDir, { recursive: true, force: true }).catch(() => {})
  nitro.options._config.storage = defu(nitro.options._config.storage, {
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
    prerenderer.options.virtual[ROUTE_RULES_ID] = () => getRouteRulesModule(nuxt, prerenderer)
    unifyRuntimeRouteRules(prerenderer)
  })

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
    },
    capabilities: { server: true, dev: true },
    runtime: {
      runtimeConfig: 'nitropack/runtime',
      server: resolve(distDir, 'runtime/server'),
    },
    preview: { command: () => resolveNitroCommand(nitro.options.commands.preview, nitro.options) },
    deploy: { command: () => resolveNitroDeployCommand(nitro.options.commands.deploy, nitro.options) },
  }, nuxt)
  const createdRouteRules = nitro.options.routeRules
  await nuxt.callHook('nitro:init', nitro)

  // TODO: remove the Nitro virtual template context fallback before Nuxt 5 is released
  wrapNitroVirtualTemplates(nuxt, nitro.options.virtual, new Set(Object.keys(serverRuntime.modules)))
  let reportedDroppedRouteRules = false
  nitro.hooks.hook('rollup:before', (nitro) => {
    if (reportedDroppedRouteRules || nitro.options.routeRules === createdRouteRules) { return }
    // nitropack adds a cache rule for public asset directories served with a `maxAge`
    const keys = new Set([...builtInRouteRuleKeys, ...nitro.options.publicAssets.map(asset => `${asset.baseURL}/**`)])
    const dropped = [...keys].filter(key => key in createdRouteRules && !(key in nitro.options.routeRules))
    if (dropped.length) {
      reportedDroppedRouteRules = true
      nitroBuildDiagnostics.NUXT_B9017({ keys: dropped.map(key => `\`${key}\``).join(', ') })
    }
  })

  // a missing `dir` is otherwise silent: nitro registers the base URL and serves a hard 404 from it
  const reportedPublicAssets = new Set<string>()
  const warnMissingPublicAssets = () => {
    for (const asset of nitro.options.publicAssets || []) {
      if (!asset?.dir || reportedPublicAssets.has(asset.dir)) { continue }
      // dirs within the build dir are generated later in the build
      const isGenerated = !relative(nuxt.options.buildDir, asset.dir).startsWith('..')
      if (!existsSync(asset.dir) && !isGenerated) {
        reportedPublicAssets.add(asset.dir)
        bundlerDiagnostics.NUXT_B7023({
          dir: asset.dir,
          baseURL: joinURL('/', asset.baseURL || '/', '**'),
          resolvedFrom: 'your server directory and then your project root',
        })
      }
    }
  }
  if (nuxt.options.dev) {
    nitro.hooks.hook('dev:start', warnMissingPublicAssets)
  } else {
    nitro.hooks.hook('rollup:before', warnMissingPublicAssets)
  }

  setupVuePackage(nuxt, nitro)

  // Instrument Nitro rollup plugins for perf tracking
  if (nuxt._perf) {
    const perf = nuxt._perf
    nitro.hooks.hook('prerender:config', () => perf.startPhase('nitro:prerender'))
    nitro.hooks.hook('prerender:done', () => perf.endPhase('nitro:prerender'))
    nitro.hooks.hook('rollup:before', (_nitro, rollupConfig) => {
      timePluginHooks(perf, rollupConfig.plugins || [])
    })
  }

  nuxt['~runtimeDependencies'] ||= []
  nuxt['~runtimeDependencies']!.push(
    ...runtimeDependencies,
    'unhead', '@unhead/vue', '@nuxt/devalue', 'unstorage',
    // ensure we only have one version of vue if nitro is going to inline anyway
    ...nitro.options.inlineDynamicImports ? ['vue', '@vue/server-renderer'] : [],
  )

  addVitePlugin({
    name: 'nuxt:nitro:ssr-conditions',
    configEnvironment (name, config) {
      if (name === 'ssr') {
        config.resolve ||= {}
        config.resolve.conditions = [...nitro.options.exportConditions || [], 'import']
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
  nitro.vfs = nuxt.vfs = nitro.vfs || nuxt.vfs || {}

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
        if (!clientConfig!.resolve) { clientConfig!.resolve!.alias = {} }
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

  // Setup handlers
  const devMiddlewareHandler = dynamicEventHandler()
  nitro.options.devHandlers.unshift({ handler: devMiddlewareHandler })
  addDevServerHandlers(nitro.options.devHandlers, nuxt.options.devServerHandlers as NitroBuilderOptions['devHandlers'])
  nitro.options.devHandlers = toPortableDevHandlers(nitro.options.devHandlers)
  if (nuxt.options.dev) {
    nitro.options.plugins.push(resolve(distDir, 'runtime/plugins/dev-errors'))
    nitro.options.handlers.unshift({
      route: joinURL(nuxt.options.devServer.errorChannel, '**'),
      lazy: true,
      handler: errorChannelHandler,
    })
    const peerToken = process.env[DEV_PEER_TOKEN_ENV] ||= randomBytes(32).toString('base64url')
    const errorChannel = nuxt.options.devServer.errorChannel
    const channelPaths = [...new Set([errorChannel, joinURL(nuxt.options.app.baseURL, errorChannel)].map(path => withTrailingSlash(path)))]
    nitro.options.devHandlers.unshift({
      handler: defineEventHandler(event => vouchForLoopbackPeer(event, channelPaths, peerToken)),
    })
  }
  nitro.options.handlers.unshift({
    route: '/__nuxt_error',
    lazy: true,
    handler: resolve(distDir, 'runtime/handlers/renderer'),
  })

  // TODO: refactor into a module when this is more full-featured
  // add Chrome devtools integration
  if (nuxt.options.experimental.chromeDevtoolsProjectSettings) {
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
          setResponseStatus(event, 403)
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
    nitro.hooks.hook('rollup:before', (nitro) => {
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
    }

    for (const handler of [...nitro.scannedHandlers, ...nitro.options.handlers]) {
      if (!handler.route || normalize(handler.handler) === errorChannelHandler) { continue }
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

  // In dev, nitro rescans its handlers on a debounce, while Nuxt regenerates templates as soon as
  // the watch event fires - so the route types can be written from a handler list that is one edit
  // stale. `types:extend` runs immediately after each rescan, which is the point at which the list
  // is current, so regenerate them again from here.
  if (nuxt.options.dev) {
    nitro.hooks.hook('types:extend', async () => {
      await nuxt.callHook('builder:generateApp', {
        filter: template => template.filename === 'server-routes.d.ts',
      })
    })
  }

  // ensure Nitro types only apply to server directory and not the whole root directory
  nitro.hooks.hook('types:extend', (types) => {
    types.tsConfig ||= {}
    const rootDirGlob = relativeWithDot(typesDir, join(nuxt.options.rootDir, '**/*'))
    types.tsConfig.include = types.tsConfig.include?.filter(i => i !== rootDirGlob)
  })

  // Add typed route responses
  nuxt.hook('prepare:types', async (opts) => {
    // in dev Nitro's own watcher writes these again once handlers have been scanned, but
    // the project `tsconfig.json` references `tsconfig.server.json`, so it has to exist
    // before anything resolves the references
    await writeTypes(nitro)
    // Exclude nitro output dir from typescript
    opts.tsConfig.exclude ||= []
    opts.tsConfig.exclude.push(relative(typesDir, resolve(nuxt.options.rootDir, nitro.options.output.dir)))
    opts.tsConfig.exclude.push(relative(typesDir, resolve(nuxt.options.rootDir, nuxt.options.serverDir)))
    opts.references.push({ path: resolve(nuxt.options.buildDir, 'types/nitro.d.ts') })

    // the generated route types import the request-shape extractors by package name, which the app
    // program cannot resolve on its own: this package is a dependency of `nuxt`, not of the project
    opts.tsConfig.compilerOptions ||= {}
    opts.tsConfig.compilerOptions.paths ||= {}
    opts.tsConfig.compilerOptions.paths[REQUEST_TYPES_MODULE] = [resolve(distDir, 'request-types')]
    Object.assign(opts.tsConfig.compilerOptions.paths, ownTypePaths)

    opts.nodeTsConfig.compilerOptions ||= {}
    opts.nodeTsConfig.compilerOptions.paths ||= {}
    Object.assign(opts.nodeTsConfig.compilerOptions.paths, ownNodeTypePaths)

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
    Object.assign(opts.sharedTsConfig.compilerOptions.paths, ownTypePaths)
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
        const rootIgnored = nitro.options.prerender.ignore.some((pattern) => {
          if (typeof pattern === 'function') { return pattern('/') === true }
          return pattern instanceof RegExp && new RegExp(pattern.source, pattern.flags).test('/')
        })
        const fold = !nuxt.options.router.options.sensitive
        const ruleRoutes = Object.entries(nitro.options.routeRules).map(([route, data]) => ({ route, method: '', data }))
        const rootRules = resolveRouteRules<NitroRouteRules>(createNormalizedRouteRulesRouter(ruleRoutes, '', fold), '/', fold)

        // Both routes write to index.html, so only prerender the fallback if the root won't be rendered.
        if (!routes.has('/') || rootIgnored || rootRules.prerender === false) {
          routes.add('/index.html')
        } else {
          routes.delete('/index.html')
        }
      }
    })
  }

  // Copy public assets after prerender so app manifest can be present
  if (!nuxt.options.dev) {
    nitro.hooks.hook('rollup:before', async (nitro) => {
      await copyPublicAssets(nitro)
      await nuxt.callHook('nitro:build:public-assets', nitro)
    })
  }

  async function symlinkDist () {
    if (nitro.options.static) {
      await linkStaticDist(nuxt.options.rootDir, nitro.options.output.publicDir)
    }
  }

  // nuxt dev
  let waitUntilCompile: Promise<void> | undefined
  if (nuxt.options.dev) {
    let nitroBuilt = false
    // nitropack re-parses inlined virtual modules on every dev build; the
    // webpack/rspack SSR bundle is large enough that this dominates build time, so
    // persist it to disk and keep it external to the rollup graph instead.
    const diskServerEntry = join(nuxt.options.buildDir, 'dist/server/server.dev.mjs')
    nitro.options.rollupConfig = defu(nitro.options.rollupConfig, { external: [/server\.dev\.mjs/] })
    for (const builder of ['webpack', 'rspack'] as const) {
      nuxt.hook(`${builder}:compile`, ({ name, compiler }) => {
        if (name === 'server') {
          nitro.options.virtual['nuxt/internal/entry'] = () => {
            const memfs = compiler.outputFileSystem as typeof import('node:fs')
            mkdirSync(join(nuxt.options.buildDir, 'dist/server'), { recursive: true })
            writeFileSync(diskServerEntry, memfs.readFileSync(join(nuxt.options.buildDir, 'dist/server/server.mjs'), 'utf-8'))
            return `export { default } from ${JSON.stringify(pathToFileURL(diskServerEntry).href + '?v=' + Date.now())}`
          }
        }
      })
    }
    for (const builder of ['webpack', 'rspack', 'rsbuild'] as const) {
      nuxt.hook(`${builder}:compiled`, () => {
        if (nitroBuilt) { nitro.hooks.callHook('rollup:reload') }
      })
    }
    nuxt.hook('vite:compiled', () => { nuxt.server.reload() })
    // the renderer config re-exports the head entries hoisted from the app component
    nuxt.hook('app:templatesGenerated', async (_app, templates) => {
      if (nitroBuilt && templates.some(template => template.filename === 'unhead.config.mjs')) {
        await nitro.hooks.callHook('rollup:reload')
      }
    })

    nuxt.hook('server:devHandler', (h, options) => {
      devMiddlewareHandler.set(defineEventHandler((event) => {
        if (options.cors(event.path)) {
          const isPreflight = handleCors(event, nuxt.options.devServer.cors)
          if (isPreflight) {
            return null
          }
          setHeader(event, 'Vary', 'Origin')
        }
        return h(event)
      }))
    })
    nuxt.server = createDevServer(nitro)

    waitUntilCompile = new Promise<void>(resolve => nitro.hooks.hook('compiled', () => {
      nitroBuilt = true
      resolve()
    }))
  }

  // nuxt build/dev
  nuxt.hook('build:done', async () => {
    nuxt._perf?.startPhase('nitro:build')
    try {
      await nuxt.callHook('nitro:build:before', nitro)
      await prepare(nitro)
      if (nuxt.options.dev) {
        await build(nitro)
        await waitUntilCompile
        return
      }

      await prerender(nitro)

      logger.restoreAll()
      try {
        const report = nitro.options.static
          ? undefined
          : await startBuildEnvironment({ name: 'nitro', consumer: 'server', builder: 'rollup' }, nuxt)
        await build(nitro)
        await report?.done(nitro.options.output.serverDir)
      } finally {
        logger.wrapAll()
      }

      await symlinkDist()
    } finally {
      nuxt._perf?.endPhase('nitro:build')
    }
  })
}

/** Give the route rules in the runtime config of `nitro` the unified keys its runtime matcher returns. */
function unifyRuntimeRouteRules (nitro: Nitro) {
  nitro.hooks.hook('rollup:before', (nitro, rollupConfig) => {
    const plugins = rollupConfig.plugins as Plugin[]
    plugins.push({
      name: 'nuxt:unify-route-rules',
      buildStart () {
        const routeRules = { ...nitro.options.routeRules }
        unifyDynamicRouteRuleSegments(routeRules)
        nitro.options.runtimeConfig.nitro.routeRules = routeRules
      },
    })
  })
}

function getDevHandlerAllowedHosts (nuxt: Nuxt): ReadonlySet<string> | true {
  const sources = [nuxt.options.devServer.allowedHosts, nuxt.options.vite?.server?.allowedHosts]
  if (sources.includes(true)) {
    return true
  }
  const hosts = new Set(LOOPBACK_HOSTS)
  for (const host of sources.flatMap(allowedHosts => Array.isArray(allowedHosts) ? allowedHosts : [])) {
    if (typeof host === 'string' && host) {
      hosts.add(host)
    }
  }
  return hosts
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
    addRoute(router, '', pattern, data)
  }
  const prelude = fold ? `const foldRouteCase = ${foldRouteCase.toString()};` : ''
  const lookup = fold ? 'match(method, foldRouteCase(path))' : 'match(method, path)'
  return `/* @__PURE__ */ (() => {${prelude}const match = ${compileRouterToString(router)};return (method, path) => ${lookup};})()`
}

/**
 * Splits a rou3 node key, in which `*` marks a single matched segment and `**` the remaining
 * ones, into the segments Nuxt emits types from. Consecutive static parts are kept together so
 * the generated tree stays shallow.
 */
function toRouteSegments (nodeKey: string): ServerRouteSegment[] {
  const segments: ServerRouteSegment[] = []
  let staticValue = ''

  for (const part of nodeKey.split('/')) {
    if (!part) { continue }
    if (part !== '*' && part !== '**') {
      staticValue += `/${part}`
      continue
    }
    if (staticValue) {
      segments.push({ type: 'static', value: staticValue })
      staticValue = ''
    }
    segments.push(part === '*' ? { type: 'dynamic' } : { type: 'wildcard' })
  }

  if (staticValue) {
    segments.push({ type: 'static', value: staticValue })
  }

  return segments.length ? segments : [{ type: 'static', value: '/' }]
}

async function resolveOwnTypePaths (h3PackageJson: string, options?: { entry?: boolean }): Promise<Record<string, [string]>> {
  const [own, crossws] = await Promise.all([
    resolveTypePaths(['nitropack/types', 'nitropack/runtime', 'nitropack', 'h3'], [fileURLToPath(new URL('.', import.meta.url))], options),
    resolveTypePaths(['crossws'], [dirname(h3PackageJson)], options),
  ])
  return Object.fromEntries([...own, ...crossws].map(([pkg, path]) => [pkg, [path]]))
}
