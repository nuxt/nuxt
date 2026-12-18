import type { NuxtOptions } from '@nuxt/schema'

import { optionsDiagnostics } from '../diagnostics.ts'
import { assign, bool, isObject, objectOrEmpty, oneOf, withDefaults } from '../validate.ts'
import type { RawConfig } from '../validate.ts'

export type ExperimentalOptions = Pick<NuxtOptions, 'future' | 'features' | 'experimental'>

type Resolved = Pick<NuxtOptions, 'dev' | 'test' | 'ssr' | 'debug' | 'builder' | 'typescript' | 'rootDir' | 'srcDir'> & { compatibilityVersion: number }

/** `future.compatibilityVersion`, which decides the defaults of several other options. */
export function resolveCompatibilityVersion (input: RawConfig): number {
  const compatibilityVersion = objectOrEmpty(input.future).compatibilityVersion
  return typeof compatibilityVersion === 'number' ? compatibilityVersion : 4
}

export function resolveExperimental (input: RawConfig, resolved: Resolved): ExperimentalOptions & { nitroAutoImports: boolean } {
  const { experimental, nitroAutoImports } = resolveExperimentalNamespace(input.experimental, resolved)
  return {
    future: resolveFuture(input.future, experimental, resolved),
    features: resolveFeatures(input.features, experimental, resolved),
    experimental,
    nitroAutoImports,
  }
}

function resolveFuture (value: unknown, experimental: unknown, resolved: Resolved): NuxtOptions['future'] {
  const future = objectOrEmpty(value)

  const isFutureOption = typeof future.typescriptBundlerResolution === 'boolean'
  let typescriptBundlerResolution = isFutureOption
    ? future.typescriptBundlerResolution
    : objectOrEmpty(experimental).typescriptBundlerResolution
  if (typescriptBundlerResolution === false) {
    optionsDiagnostics.NUXT_B5050({ option: isFutureOption ? 'future.typescriptBundlerResolution' : 'experimental.typescriptBundlerResolution' })
  }
  if (typeof typescriptBundlerResolution !== 'boolean') {
    const moduleResolution = (resolved.typescript as RawConfig | undefined)?.tsConfig?.compilerOptions?.moduleResolution
    typescriptBundlerResolution = moduleResolution ? moduleResolution.toLowerCase() === 'bundler' : true
  }

  return assign(withDefaults(value, { multiApp: false }), {
    compatibilityVersion: resolved.compatibilityVersion,
    typescriptBundlerResolution,
  })
}

const NO_SCRIPTS_VALUES = ['production', 'all'] as const

function resolveFeatures (value: unknown, experimental: unknown, resolved: Resolved): NuxtOptions['features'] {
  const features = objectOrEmpty(value)
  const legacy = objectOrEmpty(experimental)

  const inlineStylesInput = typeof features.inlineStyles === 'boolean' || typeof features.inlineStyles === 'function'
    ? features.inlineStyles
    : legacy.inlineSSRStyles as undefined | boolean
  const inlineStyles = inlineStylesInput === false || resolved.dev || (!resolved.ssr && !inlineStylesInput)
    ? false
    : inlineStylesInput ?? ((id?: string) => !!id && id.includes('.vue'))

  const noScripts = features.noScripts === true
    ? 'production'
    : features.noScripts === false || NO_SCRIPTS_VALUES.includes(features.noScripts)
      ? features.noScripts
      : (legacy.noScripts && 'production') ?? false

  return assign(value, {
    inlineStyles,
    devLogs: typeof features.devLogs === 'boolean' || features.devLogs === 'silent'
      ? features.devLogs
      : resolved.dev && !resolved.test,
    noScripts,
  })
}

const EMIT_ROUTE_CHUNK_ERROR_VALUES = ['manual', 'automatic', 'automatic-immediate'] as const

const WATCHERS = ['chokidar', 'parcel', 'chokidar-granular', 'builder'] as const

// Indexing crawlers only. `chrome-lighthouse` is absent so that audit tools measure the same
// streamed response real users get.
const DEFAULT_BOT_REGEX = /bot\b|crawl|spider|slurp|facebookexternalhit|google\b|bing\b|yandex\b|baidu\b|duckduck/i

function resolveExperimentalNamespace (value: unknown, resolved: Resolved): { experimental: NuxtOptions['experimental'], nitroAutoImports: boolean } {
  const experimental = objectOrEmpty(value)
  const v5 = resolved.compatibilityVersion >= 5

  const ssrStreaming = isObject(experimental.ssrStreaming) ? experimental.ssrStreaming as { enabled?: boolean, botRegex?: RegExp } : null
  const ssrStreamingEnabled = experimental.ssrStreaming === true || (ssrStreaming !== null && ssrStreaming.enabled !== false)

  if (experimental.nitroViteEnvironment === true) {
    optionsDiagnostics.NUXT_B5039()
  }

  const routeTypedFetch = bool('experimental.routeTypedFetch', experimental.routeTypedFetch, v5)
  const nitroAutoImports = bool('experimental.nitroAutoImports', experimental.nitroAutoImports, !v5)

  const defaults = objectOrEmpty(experimental.defaults)

  const staticRoutes = bool('experimental.staticRoutes', experimental.staticRoutes, v5)
  const namespace = assign(withDefaults(value, {
    runtimeBaseURL: true,
    decorators: false,
    externalVue: true,
    serverAppConfig: true,
    templateRouteInjection: true,
    restoreState: false,
    renderJsonPayloads: true,
    noVueServer: false,
    templateDiagnostics: true,
    webmcp: false,
    clientFallback: false,
    crossOriginPrefetch: false,
    speculationRules: true,
    deferPrefetchHints: true,
    viewTransition: false,
    writeEarlyHints: false,
    localLayerAliases: true,
    appManifest: true,
    checkOutdatedBuildInterval: 1000 * 60 * 60,
    asyncContext: false,
    headNext: true,
    inlineRouteRules: false,
    extraPageMetaExtractionKeys: [],
    cookieStore: true,
    clientNodeCompat: false,
    navigationRepaint: true,
    buildCache: false,
    chromeDevtoolsProjectSettings: true,
    templateImportResolution: true,
    stripNeverHydratedData: false,
    globalFetch: false,
    enforceModuleCompatibility: false,
    entryImportMap: true,
    compileHints: true,
    layoutChunk: true,
    parallelBuild: true,
    clearBuildHooks: true,
    compilerComponentResolution: true,
  }), {
    routeTypedFetch,
    strictRouteTypes: routeTypedFetch && (experimental.strictRouteTypes === 'isomorphic' || typeof experimental.strictRouteTypes === 'boolean') ? experimental.strictRouteTypes : false,
    asyncEntry: bool('experimental.asyncEntry', experimental.asyncEntry, false),
    emitRouteChunkError: resolveEmitRouteChunkError(experimental.emitRouteChunkError),
    payloadExtraction: !resolved.ssr
      ? false
      : experimental.payloadExtraction === 'client' || typeof experimental.payloadExtraction === 'boolean' ? experimental.payloadExtraction : (v5 ? 'client' : true),
    inlineErrorRendering: bool('experimental.inlineErrorRendering', experimental.inlineErrorRendering, v5),
    staticRoutes,
    early404: bool('experimental.early404', experimental.early404, staticRoutes),
    prerenderErrorPages: resolvePrerenderErrorPages(experimental.prerenderErrorPages),
    ssrErrorBoundary: bool('experimental.ssrErrorBoundary', experimental.ssrErrorBoundary, v5),
    componentIslands: experimental.componentIslands === 'local+remote'
      ? { remoteIsland: true }
      : experimental.componentIslands === 'local' ? true : experimental.componentIslands ?? 'auto',
    typedPages: bool('experimental.typedPages', experimental.typedPages, v5),
    serverPathFallback: bool('experimental.serverPathFallback', experimental.serverPathFallback, true),
    watcher: oneOf('experimental.watcher', experimental.watcher, WATCHERS, v5 ? 'builder' : resolved.srcDir === resolved.rootDir ? 'chokidar-granular' : 'chokidar'),
    scanPageMeta: typeof experimental.scanPageMeta === 'boolean' || experimental.scanPageMeta === 'after-resolve' ? experimental.scanPageMeta : 'after-resolve',
    extractSerializablePageMeta: bool('experimental.extractSerializablePageMeta', experimental.extractSerializablePageMeta, v5),
    sharedPrerenderData: bool('experimental.sharedPrerenderData', experimental.sharedPrerenderData, true),
    defaults: assign(withDefaults(experimental.defaults, {
      nuxtLink: {
        componentName: 'NuxtLink',
        prefetch: true,
        prefetchOn: {
          visibility: true,
        },
      },
      useAsyncData: {
        deep: false,
      },
      useFetch: {},
    }), {
      useState: assign(defaults.useState, {
        resetOnClear: bool('experimental.defaults.useState.resetOnClear', objectOrEmpty(defaults.useState).resetOnClear, v5),
      }),
      navigateTo: assign(defaults.navigateTo, {
        noopener: bool('experimental.defaults.navigateTo.noopener', objectOrEmpty(defaults.navigateTo).noopener, v5),
      }),
    }),
    navigateToEarlyReturn: bool('experimental.navigateToEarlyReturn', experimental.navigateToEarlyReturn, v5),
    normalizeComponentNames: bool('experimental.normalizeComponentNames', experimental.normalizeComponentNames, true),
    normalizePageNames: bool('experimental.normalizePageNames', experimental.normalizePageNames, v5),
    spaLoadingTemplateLocation: oneOf('experimental.spaLoadingTemplateLocation', experimental.spaLoadingTemplateLocation, ['body', 'within'], 'body'),
    browserDevtoolsTiming: typeof experimental.browserDevtoolsTiming === 'boolean' ? experimental.browserDevtoolsTiming : resolved.dev,
    debugModuleMutation: typeof experimental.debugModuleMutation === 'boolean' ? experimental.debugModuleMutation : Boolean(resolved.debug),
    lazyHydration: bool('experimental.lazyHydration', experimental.lazyHydration, true),
    purgeCachedData: bool('experimental.purgeCachedData', experimental.purgeCachedData, true),
    prefetchPreloadTags: bool('experimental.prefetchPreloadTags', experimental.prefetchPreloadTags, false),
    granularCachedData: bool('experimental.granularCachedData', experimental.granularCachedData, true),
    alwaysRunFetchOnKeyChange: bool('experimental.alwaysRunFetchOnKeyChange', experimental.alwaysRunFetchOnKeyChange, false),
    parseErrorData: bool('experimental.parseErrorData', experimental.parseErrorData, true),
    pendingWhenIdle: bool('experimental.pendingWhenIdle', experimental.pendingWhenIdle, false),
    extractAsyncDataHandlers: bool('experimental.extractAsyncDataHandlers', experimental.extractAsyncDataHandlers, false),
    viteEnvironmentApi: bool('experimental.viteEnvironmentApi', experimental.viteEnvironmentApi, v5),
    nitroAutoImports,
    nitroViteEnvironment: false,
    typescriptPlugin: bool('experimental.typescriptPlugin', experimental.typescriptPlugin, false),
    ssrStreaming: {
      enabled: ssrStreamingEnabled,
      botRegex: ssrStreamingEnabled && ssrStreaming?.botRegex instanceof RegExp ? ssrStreaming.botRegex : DEFAULT_BOT_REGEX,
    },
    asyncCallHook: bool('experimental.asyncCallHook', experimental.asyncCallHook, !v5),
    clientNodePlaceholder: bool('experimental.clientNodePlaceholder', experimental.clientNodePlaceholder, v5),
  })

  return { experimental: namespace, nitroAutoImports }
}

function resolveEmitRouteChunkError (value: unknown): NuxtOptions['experimental']['emitRouteChunkError'] {
  if (value === true) {
    return 'manual'
  }
  if (value === false) {
    return false
  }
  return EMIT_ROUTE_CHUNK_ERROR_VALUES.includes(value as typeof EMIT_ROUTE_CHUNK_ERROR_VALUES[number])
    ? value as typeof EMIT_ROUTE_CHUNK_ERROR_VALUES[number]
    : 'automatic'
}

function resolvePrerenderErrorPages (value: unknown): boolean | number[] {
  if (!Array.isArray(value)) {
    return !!value
  }
  return value.filter((status) => {
    if (Number.isInteger(status) && status >= 400 && status <= 599) {
      return true
    }
    optionsDiagnostics.NUXT_B5020({ status: String(status) })
    return false
  })
}
