import type { NuxtOptions } from '@nuxt/schema'

import { optionsDiagnostics } from '../diagnostics.ts'
import { bool, isObject, oneOf, withDefaults } from '../validate.ts'
import type { RawConfig } from '../validate.ts'

export type ExperimentalOptions = Pick<NuxtOptions, 'future' | 'features' | 'experimental'>

type Resolved = Pick<NuxtOptions, 'dev' | 'test' | 'ssr' | 'debug' | 'builder' | 'typescript'>

export function resolveExperimental (input: RawConfig, resolved: Resolved): ExperimentalOptions {
  const experimental = resolveExperimentalNamespace(input.experimental, resolved)
  return {
    future: resolveFuture(input.future, experimental, resolved.typescript),
    features: resolveFeatures(input.features, experimental, resolved),
    experimental,
  }
}

function resolveFuture (value: unknown, experimental: RawConfig, typescript: NuxtOptions['typescript']): NuxtOptions['future'] {
  const future = withDefaults('future', value, { multiApp: false })
  if (future.compatibilityVersion !== undefined && future.compatibilityVersion !== 5) {
    optionsDiagnostics.NUXT_B5029({ value: String(future.compatibilityVersion) })
  }

  const isFutureOption = typeof future.typescriptBundlerResolution === 'boolean'
  let typescriptBundlerResolution = isFutureOption
    ? future.typescriptBundlerResolution
    : experimental.typescriptBundlerResolution
  if (typescriptBundlerResolution === false) {
    optionsDiagnostics.NUXT_B5050({ option: isFutureOption ? 'future.typescriptBundlerResolution' : 'experimental.typescriptBundlerResolution' })
  }
  if (typeof typescriptBundlerResolution !== 'boolean') {
    const moduleResolution = typescript.tsConfig?.compilerOptions?.moduleResolution
    typescriptBundlerResolution = moduleResolution ? moduleResolution.toLowerCase() === 'bundler' : true
  }

  return {
    ...future,
    compatibilityVersion: 5,
    // eslint-disable-next-line @typescript-eslint/no-deprecated
    typescriptBundlerResolution,
  } as NuxtOptions['future']
}

const NO_SCRIPTS_VALUES = ['production', 'all'] as const

function resolveFeatures (value: unknown, experimental: RawConfig, resolved: Resolved): NuxtOptions['features'] {
  const features = withDefaults('features', value, {})

  const inlineStylesInput = typeof features.inlineStyles === 'boolean' || typeof features.inlineStyles === 'function'
    ? features.inlineStyles
    : experimental.inlineSSRStyles as undefined | boolean
  const inlineStyles = inlineStylesInput === false || resolved.dev || !resolved.ssr
    ? false
    : inlineStylesInput ?? ((id?: string) => !!id && id.includes('.vue'))

  // TODO: remove the `experimental.asyncContext` fallback in Nuxt 6, with `NUXT_B5051`
  const deprecatedAsyncContext = experimental.asyncContext
  delete experimental.asyncContext
  if (deprecatedAsyncContext !== undefined) {
    optionsDiagnostics.NUXT_B5051()
  }

  const noScripts = features.noScripts === true
    ? 'production'
    : features.noScripts === false || NO_SCRIPTS_VALUES.includes(features.noScripts)
      ? features.noScripts
      : (experimental.noScripts && 'production') ?? false

  return {
    ...features,
    inlineStyles,
    devLogs: typeof features.devLogs === 'boolean' || features.devLogs === 'silent'
      ? features.devLogs
      : resolved.dev && !resolved.test,
    noScripts,
    asyncContext: typeof features.asyncContext === 'boolean'
      ? features.asyncContext
      : bool('features.asyncContext', features.asyncContext, bool('experimental.asyncContext', deprecatedAsyncContext, false)),
  } as NuxtOptions['features']
}

function resolveComponentIslands (value: unknown): NuxtOptions['experimental']['componentIslands'] {
  if (value === 'v1' || (isObject(value) && value.version === 'v1')) {
    throw optionsDiagnostics.NUXT_B5052({ value: value === 'v1' ? '\'v1\'' : '{ version: \'v1\' }' }, { method: 'error' })
  }
  if (value === 'v2') {
    optionsDiagnostics.NUXT_B5053({ option: '\'v2\'' })
    return true
  }
  if (isObject(value) && ('version' in value || 'selectiveClient' in value)) {
    const resolved = { ...value }
    for (const option of ['version', 'selectiveClient']) {
      if (option in resolved) {
        optionsDiagnostics.NUXT_B5053({ option: `${option}: ${JSON.stringify(resolved[option])}` })
        delete resolved[option]
      }
    }
    return resolved
  }
  if (value === 'local+remote') {
    return { remoteIsland: true }
  }
  if (value === 'local') {
    return true
  }
  return (value ?? 'auto') as NuxtOptions['experimental']['componentIslands']
}

const EMIT_ROUTE_CHUNK_ERROR_VALUES = ['manual', 'automatic', 'automatic-immediate'] as const

// Indexing crawlers only. `chrome-lighthouse` is absent so that audit tools measure the same
// streamed response real users get.
const DEFAULT_BOT_REGEX = /bot\b|crawl|spider|slurp|facebookexternalhit|google\b|bing\b|yandex\b|baidu\b|duckduck/i

function resolveExperimentalNamespace (value: unknown, resolved: Resolved): NuxtOptions['experimental'] {
  const experimental = withDefaults('experimental', value, {
    runtimeBaseURL: false,
    decorators: false,
    templateRouteInjection: true,
    restoreState: false,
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
    headNext: true,
    inlineRouteRules: false,
    extraPageMetaExtractionKeys: [],
    cookieStore: true,
    defaults: {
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
    },
    clientNodeCompat: false,
    navigationRepaint: true,
    buildCache: false,
    chromeDevtoolsProjectSettings: true,
    templateImportResolution: true,
    stripNeverHydratedData: false,
    enforceModuleCompatibility: false,
    entryImportMap: true,
    compileHints: true,
    layoutChunk: true,
    parallelBuild: true,
    clearBuildHooks: true,
    compilerComponentResolution: true,
  })

  if (experimental.parseErrorData === false) {
    optionsDiagnostics.NUXT_B5016()
  }

  const ssrStreaming = isObject(experimental.ssrStreaming) ? experimental.ssrStreaming as { enabled?: boolean, botRegex?: RegExp } : null
  const ssrStreamingEnabled = experimental.ssrStreaming === true || (ssrStreaming !== null && ssrStreaming.enabled !== false)
  const staticRoutes = bool('experimental.staticRoutes', experimental.staticRoutes, true)

  return {
    ...experimental,
    staticRoutes,
    early404: bool('experimental.early404', experimental.early404, staticRoutes),
    strictRouteTypes: experimental.strictRouteTypes === 'isomorphic' || typeof experimental.strictRouteTypes === 'boolean' ? experimental.strictRouteTypes : false,
    asyncEntry: bool('experimental.asyncEntry', experimental.asyncEntry, false),
    emitRouteChunkError: resolveEmitRouteChunkError(experimental.emitRouteChunkError),
    payloadExtraction: !resolved.ssr
      ? false
      : experimental.payloadExtraction === 'client' || typeof experimental.payloadExtraction === 'boolean' ? experimental.payloadExtraction : 'client',
    prerenderErrorPages: resolvePrerenderErrorPages(experimental.prerenderErrorPages),
    ssrErrorBoundary: typeof experimental.ssrErrorBoundary === 'boolean' ? experimental.ssrErrorBoundary : true,
    componentIslands: resolveComponentIslands(experimental.componentIslands),
    typedPages: bool('experimental.typedPages', experimental.typedPages, true),
    serverPathFallback: bool('experimental.serverPathFallback', experimental.serverPathFallback, true),
    watcher: oneOf('experimental.watcher', experimental.watcher, ['chokidar', 'parcel', 'chokidar-granular', 'builder'], 'builder'),
    scanPageMeta: typeof experimental.scanPageMeta === 'boolean' || experimental.scanPageMeta === 'after-resolve' ? experimental.scanPageMeta : 'after-resolve',
    extractSerializablePageMeta: bool('experimental.extractSerializablePageMeta', experimental.extractSerializablePageMeta, true),
    sharedPrerenderData: bool('experimental.sharedPrerenderData', experimental.sharedPrerenderData, true),
    defaults: {
      ...experimental.defaults,
      useState: {
        ...experimental.defaults.useState,
        resetOnClear: bool('experimental.defaults.useState.resetOnClear', experimental.defaults.useState?.resetOnClear, true),
      },
      navigateTo: {
        ...experimental.defaults.navigateTo,
        noopener: bool('experimental.defaults.navigateTo.noopener', experimental.defaults.navigateTo?.noopener, true),
      },
    },
    navigateToEarlyReturn: bool('experimental.navigateToEarlyReturn', experimental.navigateToEarlyReturn, true),
    normalizePageNames: bool('experimental.normalizePageNames', experimental.normalizePageNames, true),
    spaLoadingTemplateLocation: oneOf('experimental.spaLoadingTemplateLocation', experimental.spaLoadingTemplateLocation, ['body', 'within'], 'body'),
    browserDevtoolsTiming: typeof experimental.browserDevtoolsTiming === 'boolean' ? experimental.browserDevtoolsTiming : resolved.dev,
    debugModuleMutation: typeof experimental.debugModuleMutation === 'boolean' ? experimental.debugModuleMutation : Boolean(resolved.debug),
    lazyHydration: bool('experimental.lazyHydration', experimental.lazyHydration, true),
    purgeCachedData: bool('experimental.purgeCachedData', experimental.purgeCachedData, true),
    prefetchPreloadTags: bool('experimental.prefetchPreloadTags', experimental.prefetchPreloadTags, false),
    granularCachedData: bool('experimental.granularCachedData', experimental.granularCachedData, true),
    alwaysRunFetchOnKeyChange: bool('experimental.alwaysRunFetchOnKeyChange', experimental.alwaysRunFetchOnKeyChange, false),
    // eslint-disable-next-line @typescript-eslint/no-deprecated
    parseErrorData: true,
    pendingWhenIdle: bool('experimental.pendingWhenIdle', experimental.pendingWhenIdle, false),
    extractAsyncDataHandlers: bool('experimental.extractAsyncDataHandlers', experimental.extractAsyncDataHandlers, false),
    nitroAutoImports: bool('experimental.nitroAutoImports', experimental.nitroAutoImports, false),
    typescriptPlugin: bool('experimental.typescriptPlugin', experimental.typescriptPlugin, false),
    ssrStreaming: {
      enabled: ssrStreamingEnabled,
      botRegex: ssrStreamingEnabled && ssrStreaming?.botRegex instanceof RegExp ? ssrStreaming.botRegex : DEFAULT_BOT_REGEX,
    },
    // eslint-disable-next-line @typescript-eslint/no-deprecated
    nitroViteEnvironment: resolveNitroViteEnvironment(experimental.nitroViteEnvironment, resolved),
    asyncCallHook: bool('experimental.asyncCallHook', experimental.asyncCallHook, false),
    clientNodePlaceholder: bool('experimental.clientNodePlaceholder', experimental.clientNodePlaceholder, true),
  } as NuxtOptions['experimental']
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

function resolveNitroViteEnvironment (value: unknown, resolved: Resolved): boolean {
  if (resolved.builder !== '@nuxt/vite-builder') {
    if (value === true) {
      optionsDiagnostics.NUXT_B5027()
    }
    return false
  }
  if (value === false && !resolved.test) {
    optionsDiagnostics.NUXT_B5044()
  }
  return true
}
