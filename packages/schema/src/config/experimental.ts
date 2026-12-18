import { booleanOr, defineResolvers, oneOf } from '../utils/definition.ts'
import { schemaDiagnostics } from '../diagnostics.ts'

export default defineResolvers({
  future: {
    compatibilityVersion: {
      // force resolution to `4` no matter what users pass
      $resolve: val => typeof val === 'number' ? val as 4 | 5 : 4,
    },
    multiApp: false,
    typescriptBundlerResolution: {
      async $resolve (val, get) {
        const isFutureOption = typeof val === 'boolean'
        // @ts-expect-error TODO: remove in v3.10
        val = isFutureOption ? val : await (get('experimental')).then(e => e?.typescriptBundlerResolution as string | undefined)
        if (val === false) {
          schemaDiagnostics.NUXT_B5050({ option: isFutureOption ? 'future.typescriptBundlerResolution' : 'experimental.typescriptBundlerResolution' })
        }
        if (typeof val === 'boolean') { return val }
        const setting = await get('typescript.tsConfig').then(r => r?.compilerOptions?.moduleResolution)
        if (setting) {
          return setting.toLowerCase() === 'bundler'
        }
        return true
      },
    },
  },
  features: {
    inlineStyles: {
      async $resolve (_val, get) {
        const val = typeof _val === 'boolean' || typeof _val === 'function'
          ? _val
          // @ts-expect-error TODO: legacy property - remove in v3.10
          : await (get('experimental')).then(e => e?.inlineSSRStyles) as undefined | boolean
        if (
          val === false ||
          (await get('dev')) ||
          (!val && (await get('ssr')) === false)
        ) {
          return false
        }
        // Enabled by default for prod with ssr (for vue components)
        return val ?? ((id?: string) => !!id && id.includes('.vue'))
      },
    },
    devLogs: {
      async $resolve (val, get) {
        if (typeof val === 'boolean' || val === 'silent') {
          return val
        }
        const [isDev, isTest] = await Promise.all([get('dev'), get('test')])
        return isDev && !isTest
      },
    },
    noScripts: {
      async $resolve (val, get) {
        const isValidLiteral = (val: unknown): val is 'production' | 'all' => {
          return typeof val === 'string' && ['production', 'all'].includes(val)
        }
        return val === true
          ? 'production'
          : val === false || isValidLiteral(val)
            ? val
            // @ts-expect-error TODO: legacy property - remove in v3.10
            : (await (get('experimental')).then(e => e?.noScripts as boolean | undefined && 'production') ?? false)
      },
    },
  },
  experimental: {
    routeTypedFetch: {
      $resolve: async (val, get) => typeof val === 'boolean' ? val : (await get('future.compatibilityVersion')) >= 5,
    },
    strictRouteTypes: {
      // there is nothing for this to constrain while requests are typed from nitro's `InternalApi`
      async $resolve (val, get) {
        if (!(await get('experimental.routeTypedFetch'))) {
          return false
        }
        return val === 'isomorphic' || typeof val === 'boolean' ? val : false
      },
    },
    runtimeBaseURL: true,
    decorators: false,
    asyncEntry: booleanOr(false),

    // TODO: Remove when nitro has support for mocking traced dependencies
    // https://github.com/nitrojs/nitro/issues/1118
    externalVue: true,
    serverAppConfig: true,
    emitRouteChunkError: {
      $resolve: (val) => {
        if (val === true) {
          return 'manual'
        }
        if (val === 'reload') {
          return 'automatic'
        }
        if (val === false) {
          return false
        }

        const validOptions = new Set(['manual', 'automatic', 'automatic-immediate'] as const)
        type EmitRouteChunkError = typeof validOptions extends Set<infer Option> ? Option : never
        if (typeof val === 'string' && validOptions.has(val as EmitRouteChunkError)) {
          return val as EmitRouteChunkError
        }

        return 'automatic'
      },
    },
    templateRouteInjection: true,
    restoreState: false,
    renderJsonPayloads: true,
    noVueServer: false,
    /**
     * Extract the data payloads of prerendered and ISR/SWR pages into `_payload.json` files that are reused during client-side navigation.
     *
     * - `'client'`: inline the payload in the HTML for the initial render and extract it to a `_payload.json` file for client-side navigation.
     * - `true`: extract the payload to a `_payload.json` file for both the initial render and client-side navigation.
     * - `false`: disable payload extraction entirely; the payload is always inlined in the HTML.
     *
     * Defaults to `true`, or `'client'` when `future.compatibilityVersion` is `5` or higher. It is forced to `false` when `ssr` is disabled.
     * @see [Payload Extraction documentation](https://nuxt.com/docs/getting-started/prerendering#payload-extraction)
     */
    payloadExtraction: {
      $resolve: async (val, get) => {
        if ((await get('ssr')) === false) { return false }
        if (val === 'client' || typeof val === 'boolean') { return val }
        return (await get('future.compatibilityVersion')) >= 5 ? 'client' as const : true
      },
    },
    /**
     * Render the error page in the Nuxt renderer itself when a server render fails, rather than
     * handing the error to the server runtime and re-entering the renderer over an internal request.
     *
     * The error page is rendered in process, on the same request event, so the response keeps the
     * headers and cookies the failed render had already written. Page errors return the error page
     * and server route errors return JSON. When disabled, the request headers determine the format.
     *
     * Defaults to `true` when `future.compatibilityVersion` is `5` or higher.
     */
    inlineErrorRendering: {
      $resolve: async (val, get) => {
        if (typeof val === 'boolean') { return val }
        return (await get('future.compatibilityVersion')) >= 5
      },
    },

    /**
     * Server-render static error pages (such as `404.html`) when prerendering, rather than emitting an empty SPA shell.
     *
     * Pass an array of status codes between 400 and 599 to control which error pages are generated. `true` is equivalent to `[404]`.
     * @type {boolean | number[]}
     */
    prerenderErrorPages: {
      $resolve: (val) => {
        if (!Array.isArray(val)) {
          return !!val
        }
        return val.filter((status) => {
          if (Number.isInteger(status) && status >= 400 && status <= 599) {
            return true
          }
          schemaDiagnostics.NUXT_B5020({ status: String(status) })
          return false
        })
      },
    },

    /**
     * Respond with an early 404 error for requests whose path cannot match any page route,
     * without loading the Vue app, its plugins or middleware on the server.
     *
     * Page routes (including aliases) are converted to route patterns at build time and
     * requests are checked against them before server-side rendering begins.
     *
     * This is opt-in as it can break apps that rely on runtime routing: pages added
     * dynamically with `router.addRoute()` (on the server or the client), or route
     * middleware that redirects unknown paths to existing ones. It also applies to
     * `ssr: false` routes, which respond with a 404 error rather than the SPA shell when
     * no page can match. The option is disabled automatically in development, when using
     * `hashMode`, with a root-level catch-all page, and when a custom `app/router.options`
     * file may modify `routes`.
     */
    staticRoutes: {
      $resolve: async (val, get) => {
        if (typeof val === 'boolean') { return val }
        return (await get('future.compatibilityVersion')) >= 5
      },
    },

    early404: {
      $resolve: async (val, get) => {
        if (typeof val === 'boolean') { return val }
        return Boolean(await get('experimental.staticRoutes'))
      },
    },

    /**
     * Warn at build time about template mistakes the Vue compiler cannot detect:
     *
     * - a `<NuxtLink>` whose static `to` matches no page route
     * - `v-on` or `v-model` on a server component
     * - a function or class instance passed as a prop to a server component, or in the `props`
     *   of a `<NuxtIsland>`
     *
     * Warnings are printed to the terminal and, in development, shown on every open page until
     * fixed.
     *
     * The route check cannot see routes added at runtime with `router.addRoute()` or paths
     * that route middleware redirects, and is skipped when a custom `app/router.options` file
     * may modify `routes`.
     */
    templateDiagnostics: true,

    webmcp: false,

    /** @deprecated use `<NuxtErrorBoundary retry-on-client>` instead */
    // eslint-disable-next-line @typescript-eslint/no-deprecated
    clientFallback: false,
    /**
     * Allow `<NuxtErrorBoundary>` to catch errors thrown while server-rendering its default slot.
     *
     * When enabled, the boundary renders its `#error` slot on the server (with the caught error
     * serialised into the payload so the client hydrates in the same state) instead of the error
     * escaping to the top-level `error.vue` page. When disabled, the boundary only catches
     * client-side errors, and a server-rendered page whose content throws still shows the error page.
     */
    ssrErrorBoundary: {
      async $resolve (val, get) {
        return typeof val === 'boolean' ? val : (await get('future.compatibilityVersion')) >= 5
      },
    },
    crossOriginPrefetch: false,
    speculationRules: true,
    deferPrefetchHints: true,

    /**
     * Enable View Transition API integration with client-side router.
     * @see [View Transitions API](https://developer.chrome.com/docs/web-platform/view-transitions)
     * @type {ViewTransitionOptions['enabled'] | ViewTransitionOptions}
     */
    viewTransition: false,
    writeEarlyHints: false,
    componentIslands: {
      $resolve: (val) => {
        if (val === 'local+remote') {
          return { remoteIsland: true }
        }
        if (val === 'local') {
          return true
        }
        return val ?? 'auto'
      },
    },
    localLayerAliases: true,
    typedPages: {
      $resolve: async (val, get) => {
        if (typeof val === 'boolean') {
          return val
        }
        return (await get('future.compatibilityVersion')) >= 5
      },
    },
    serverPathFallback: booleanOr(true),
    appManifest: true,
    checkOutdatedBuildInterval: 1000 * 60 * 60,
    watcher: {
      $resolve: async (val, get) => {
        const validOptions = new Set(['chokidar', 'parcel', 'chokidar-granular', 'builder'] as const)
        type WatcherOption = typeof validOptions extends Set<infer Option> ? Option : never
        if (typeof val === 'string' && validOptions.has(val as WatcherOption)) {
          return val as WatcherOption
        }
        if ((await get('future.compatibilityVersion')) >= 5) {
          return 'builder' as const
        }
        const [srcDir, rootDir] = await Promise.all([get('srcDir'), get('rootDir')])
        if (srcDir === rootDir) {
          return 'chokidar-granular' as const
        }
        return 'chokidar' as const
      },
    },
    asyncContext: false,
    headNext: true,
    inlineRouteRules: false,
    scanPageMeta: {
      $resolve (val) {
        return typeof val === 'boolean' || val === 'after-resolve' ? val : 'after-resolve'
      },
    },
    extraPageMetaExtractionKeys: [],
    extractSerializablePageMeta: {
      async $resolve (val, get) {
        return typeof val === 'boolean' ? val : (await get('future.compatibilityVersion')) >= 5
      },
    },
    sharedPrerenderData: booleanOr(true),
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
      useState: {
        resetOnClear: {
          $resolve: async (val, get) => {
            return typeof val === 'boolean' ? val : (await get('future.compatibilityVersion')) >= 5
          },
        },
      },
      navigateTo: {
        noopener: {
          $resolve: async (val, get) => {
            return typeof val === 'boolean' ? val : (await get('future.compatibilityVersion')) >= 5
          },
        },
      },
      useFetch: {},
    },
    clientNodeCompat: false,
    navigationRepaint: true,
    navigateToEarlyReturn: {
      $resolve: async (val, get) => {
        return typeof val === 'boolean' ? val : (await get('future.compatibilityVersion')) >= 5
      },
    },
    buildCache: false,
    normalizeComponentNames: booleanOr(true),
    normalizePageNames: {
      $resolve: async (val, get) => {
        return typeof val === 'boolean' ? val : (await get('future.compatibilityVersion')) >= 5
      },
    },
    spaLoadingTemplateLocation: oneOf(['body', 'within'], 'body'),
    browserDevtoolsTiming: {
      $resolve: (val, get) => typeof val === 'boolean' ? val : get('dev'),
    },
    chromeDevtoolsProjectSettings: true,
    debugModuleMutation: {
      $resolve: async (val, get) => {
        return typeof val === 'boolean' ? val : Boolean(await get('debug'))
      },
    },
    lazyHydration: booleanOr(true),
    templateImportResolution: true,
    purgeCachedData: booleanOr(true),
    prefetchPreloadTags: booleanOr(false),
    granularCachedData: booleanOr(true),
    stripNeverHydratedData: false,
    globalFetch: false,
    alwaysRunFetchOnKeyChange: booleanOr(false),
    parseErrorData: booleanOr(true),
    enforceModuleCompatibility: false,
    pendingWhenIdle: booleanOr(false),
    entryImportMap: true,
    compileHints: true,
    layoutChunk: true,
    parallelBuild: true,
    extractAsyncDataHandlers: booleanOr(false),
    viteEnvironmentApi: {
      $resolve: async (val, get) => {
        return typeof val === 'boolean' ? val : (await get('future.compatibilityVersion')) >= 5
      },
    },
    nitroAutoImports: {
      $resolve: async (val, get) => {
        return typeof val === 'boolean' ? val : (await get('future.compatibilityVersion')) < 5
      },
    },
    nitroViteEnvironment: {
      $resolve: (val) => {
        if (val === true) {
          schemaDiagnostics.NUXT_B5039()
        }
        return false
      },
    },
    typescriptPlugin: booleanOr(false),
    ssrStreaming: {
      $resolve (val) {
        // Indexing crawlers only; `chrome-lighthouse` is intentionally absent
        // so audit tools measure the same streamed response real users get.
        const defaultBotRegex = /bot\b|crawl|spider|slurp|facebookexternalhit|google\b|bing\b|yandex\b|baidu\b|duckduck/i
        const obj = (val !== null && typeof val === 'object') ? val as { enabled?: boolean, botRegex?: RegExp } : null
        const isEnabled = val === true || (obj !== null && obj.enabled !== false)
        if (!isEnabled) {
          return { enabled: false as const, botRegex: defaultBotRegex }
        }
        const botRegex = obj?.botRegex instanceof RegExp ? obj.botRegex : defaultBotRegex
        return { enabled: true as const, botRegex }
      },
    },
    asyncCallHook: {
      $resolve: async (val, get) => {
        return typeof val === 'boolean' ? val : (await get('future.compatibilityVersion')) < 5
      },
    },
    clientNodePlaceholder: {
      $resolve: async (val, get) => {
        return typeof val === 'boolean' ? val : (await get('future.compatibilityVersion')) >= 5
      },
    },
    clearBuildHooks: true,
    compilerComponentResolution: true,
  },
})
