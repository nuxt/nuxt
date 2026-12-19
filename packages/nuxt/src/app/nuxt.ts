import './types/augments'

import { effectScope, getCurrentInstance, getCurrentScope, hasInjectionContext, reactive, shallowReactive } from 'vue'
import type { App, EffectScope, Ref, VNode, onErrorCaptured } from 'vue'
import type { RouteLocationNormalizedLoaded } from 'vue-router'
import { createHooks } from 'hookable'
import type { EventHandlerRequest, H3Event } from '@nuxt/nitro-server/h3'

import { getContext, hasAsyncContextInstance } from './internal/context'
import { unsetForeignInstance } from './internal/vue-instance'
import type { NuxtAppContext } from './internal/context'
import type { DevServerLog, NuxtPayload, NuxtSSRContext, NuxtServerRuntimeHooks, PluginMeta } from './types'
import type { RouteMiddleware } from './composables/router'
import type { AsyncDataExecuteOptions, AsyncDataRequestStatus } from './composables/asyncData'
import type { NuxtAppManifestMeta } from './composables/manifest'
import type { UseCookieOptions } from './composables/cookie'
import { traceAsync } from './internal/tracing'
import { guardedServerConfig } from './internal/runtime-config'
import type { PrefetchScheduler } from './internal/prefetch'
import type { LoadingIndicator } from './composables/loading-indicator'
import type { NuxtAnnouncer } from './composables/announcer'
import type { ClientHeadState } from '../head/runtime/client-head-state'
import type { AppConfig, AppConfigInput, NuxtHookCallback, NuxtHookRegistry, RuntimeConfig } from 'nuxt/schema'

import { appDiagnostics } from './diagnostics/core'
import { appId, asyncCallHook, chunkErrorEvent, componentIslands, hasIslandOptOutPlugins, hasParallelPlugins, hasPluginDependencies, hasPluginHooks, multiApp, sharedServerRuntimeConfig, tracingChannelNuxt, vapor } from '#build/nuxt.config.mjs'

export type { DevServerLog, NuxtPayload, NuxtSSRContext, PluginMeta } from './types'

export function getNuxtAppCtx (id: string = appId || 'nuxt-app'): NuxtAppContext<NuxtApp> {
  return getContext<NuxtApp>(id, {
    asyncContext: !!__NUXT_ASYNC_CONTEXT__ && import.meta.server,
  })
}

type HookResult = Promise<void> | void

// `app:error` and `app:rendered` are inherited from the server-addressable
// subset in `./types`; the hooks declared here need the DOM lib for their
// argument types (`App<Element>`, `VNode`, `ViewTransition`).
export interface RuntimeNuxtHooks extends NuxtServerRuntimeHooks {
  'app:created': (app: App<Element>) => HookResult
  'app:beforeMount': (app: App<Element>) => HookResult
  'app:mounted': (app: App<Element>) => HookResult
  'app:redirected': () => HookResult
  'app:suspense:resolve': (Component?: VNode) => HookResult
  'app:error:cleared': (options: { redirect?: string }) => HookResult
  'app:chunkError': (options: { error: any }) => HookResult
  'app:data:refresh': (keys?: string[]) => HookResult
  'app:manifest:update': (meta?: NuxtAppManifestMeta) => HookResult
  'dev:ssr-logs': (logs: DevServerLog[]) => HookResult
  'link:prefetch': (link: string) => HookResult
  'page:start': (Component?: VNode) => HookResult
  'page:finish': (Component?: VNode) => HookResult
  'page:transition:finish': (Component?: VNode) => HookResult
  'page:view-transition:start': (transition: ViewTransition) => HookResult
  'page:loading:start': () => HookResult
  'page:loading:end': () => HookResult
  'vue:setup': () => void
  'vue:error': (...args: Parameters<Parameters<typeof onErrorCaptured>[0]>) => HookResult
}

interface _NuxtApp {
  'vueApp': App<Element>
  'versions': Record<string, string>

  'hooks': NuxtHookRegistry<RuntimeNuxtHooks>
  'hook': _NuxtApp['hooks']['hook']
  'callHook': _NuxtApp['hooks']['callHook']

  'runWithContext': <T extends () => any>(fn: T) => ReturnType<T> | Promise<Awaited<ReturnType<T>>>

  [key: string]: unknown

  /** @internal */
  '_cookies'?: Record<string, unknown>
  /** @internal */
  '_cookieJar'?: Record<string, string | undefined>
  /** @internal */
  '_appliedSetCookies'?: number
  '_cookiesChanged'?: Record<string, boolean>
  /** @internal */
  '_cookieWriters'?: Set<() => void>
  /** @internal */
  '_cookieRefs'?: Map<string, { cookie: Ref<any>, sync: (opts?: UseCookieOptions<any>) => void }>
  /**
   * The id of the Nuxt application.
   * @internal */
  '_id': string
  /** @internal */
  '_scope': EffectScope
  /** @internal */
  '_asyncDataPromises': Record<string, Promise<any> | undefined>
  /** @internal */
  '_asyncData': Record<string, {
    data: Ref<unknown>
    pending: Ref<boolean>
    error: Ref<Error | undefined>
    status: Ref<AsyncDataRequestStatus>
    execute: (opts?: AsyncDataExecuteOptions) => Promise<void>
    /** @internal */
    _default: () => unknown
    /** @internal */
    _deps: number
    /** @internal */
    _on: () => void
    /** @internal */
    _off: () => void
    /** @internal */
    _init: boolean
    /** @internal */
    _handlerSettled: boolean
    /** @internal */
    _execute: (opts?: AsyncDataExecuteOptions) => Promise<void>
    /** @internal */
    _hash?: Record<string, string | undefined>
    /** @internal */
    _abortController?: AbortController
    /** @internal */
    _initialCachedData?: unknown
  } | undefined>

  /** @internal */
  '_state': Record<string, Map<EffectScope | undefined, () => unknown> | undefined>

  /** @internal */
  '_loadingIndicator'?: LoadingIndicator
  /** @internal */
  '_loadingIndicatorDeps'?: number

  /** @internal */
  '_middleware': {
    global: RouteMiddleware[]
    named: Record<string, RouteMiddleware>
  }

  /** @internal */
  '_processingMiddleware'?: string | boolean

  /** @internal */
  '_middlewareTo'?: Pick<RouteLocationNormalizedLoaded, 'meta' | 'redirectedFrom'>

  /** @internal */
  '_once': {
    [key: string]: Promise<any>
  }

  /** @internal */
  '_observer'?: { observe: (element: Element, callback: () => void, whenReady?: boolean) => () => void }

  /** @internal */
  '_appConfig': AppConfig
  /** @internal */
  '_route': RouteLocationNormalizedLoaded & {
    sync?: () => void
  }
  /**
   * Restore the real route after a prerendered page hydrates against the query-less
   * payload route. Called by `<NuxtPage>` as its `Suspense` resolves, before mounted hooks flush.
   * @internal
   */
  '~restoreDeferredRoute'?: () => void
  /**
   * The latest pending `clearError({ redirect })` call and the error it will clear, which `showError` may replace.
   * @internal
   */
  '~clearingError'?: { error: NuxtPayload['error'] }

  /** @internal */
  '_islandPromises'?: Record<string, Promise<any>>

  /** @internal */
  '_payloadRevivers': Record<string, (data: any) => any>

  /** @internal */
  '_prefetch'?: PrefetchScheduler

  /** @internal */
  '_routeAnnouncer'?: NuxtAnnouncer
  /** @internal */
  '_routeAnnouncerDeps'?: number

  /** @internal */
  '~head'?: ClientHeadState

  /** @internal */
  '~transitionPromise'?: Promise<void>
  /** @internal */
  '~transitionFinish'?: () => void

  /** @internal */
  '_announcer'?: NuxtAnnouncer
  /** @internal */
  '_announcerDeps'?: number

  // Nuxt injections
  '$config': RuntimeConfig

  'isHydrating'?: boolean
  /** @internal */
  '_appCreated'?: boolean
  'deferHydration': () => () => void | Promise<void>

  'ssrContext'?: NuxtSSRContext
  'payload': NuxtPayload
  'static': {
    data: Record<string, any>
  }

  'provide': (name: string, value: any) => void
}

// eslint-disable-next-line @typescript-eslint/no-empty-object-type
export interface NuxtApp extends _NuxtApp {}

export const NuxtPluginIndicator = '__nuxt_plugin'

export interface PluginEnvContext {
  /**
   * This enable the plugin for islands components.
   * Require `experimental.componentsIslands`.
   * @default true
   */
  islands?: boolean
}

export interface ResolvedPluginMeta {
  name?: string
  parallel?: boolean
}

export interface Plugin<Injections extends Record<string, unknown> = Record<string, unknown>> {
  (nuxt: NuxtApp): Promise<void> | Promise<{ provide?: Injections }> | void | { provide?: Injections }
  [NuxtPluginIndicator]?: true
  meta?: ResolvedPluginMeta
}

export interface ObjectPlugin<Injections extends Record<string, unknown> = Record<string, unknown>> extends PluginMeta {
  hooks?: Partial<RuntimeNuxtHooks>
  setup?: Plugin<Injections>
  env?: PluginEnvContext
  /**
   * Execute plugin in parallel with other parallel plugins.
   * @default false
   */
  parallel?: boolean
  /**
   * @internal
   */
  _name?: string
}

/** @deprecated Use `ObjectPlugin` */
export type ObjectPluginInput<Injections extends Record<string, unknown> = Record<string, unknown>> = ObjectPlugin<Injections>

export interface CreateOptions {
  vueApp: NuxtApp['vueApp']
  ssrContext?: NuxtApp['ssrContext']
  /**
   * The id of the Nuxt application, overrides the default id specified in the Nuxt config (default: `nuxt-app`).
   */
  id?: NuxtApp['_id']
}

/** @since 3.0.0 */
export function createNuxtApp (options: CreateOptions): NuxtApp {
  let hydratingCount = 0
  const nuxtApp: NuxtApp = {
    _id: options.id || appId || 'nuxt-app',
    _scope: effectScope(),
    provide: undefined,
    versions: {
      get nuxt () { return __NUXT_VERSION__ },
      get vue () { return nuxtApp.vueApp.version },
    },
    payload: shallowReactive({
      ...options.ssrContext?.payload || {},
      data: shallowReactive({}),
      state: reactive({}),
      once: new Set<string>(),
      _errors: shallowReactive({}),
    }),
    static: {
      data: {},
    },
    runWithContext <T>(fn: () => T) {
      if (import.meta.server) {
        unsetForeignInstance(nuxtApp)
      }
      if (nuxtApp._scope.active && !getCurrentScope()) {
        return nuxtApp._scope.run(() => callWithNuxt(nuxtApp, fn))
      }
      return callWithNuxt(nuxtApp, fn)
    },
    isHydrating: import.meta.client,
    deferHydration () {
      if (!nuxtApp.isHydrating) { return () => {} }

      hydratingCount++
      let called = false

      return () => {
        if (called) { return }

        called = true
        hydratingCount--

        if (hydratingCount === 0) {
          nuxtApp.isHydrating = false
          return nuxtApp.callHook('app:suspense:resolve')
        }
      }
    },
    _asyncDataPromises: Object.create(null),
    _asyncData: shallowReactive(Object.create(null)),
    _state: Object.create(null),
    _payloadRevivers: {},
    ...options,
  } as any as NuxtApp

  if (import.meta.server) {
    nuxtApp.payload.serverRendered = true
  }

  if (import.meta.server && nuxtApp.ssrContext) {
    nuxtApp.payload.path = nuxtApp.ssrContext.url

    // Expose nuxt to the renderContext
    nuxtApp.ssrContext.nuxt = nuxtApp
    nuxtApp.ssrContext.payload = nuxtApp.payload

    // Expose client runtime-config to the payload
    nuxtApp.ssrContext.config = {
      public: nuxtApp.ssrContext.runtimeConfig.public,
      app: nuxtApp.ssrContext.runtimeConfig.app,
    }
  }

  if (import.meta.client) {
    const __NUXT__ = multiApp ? window.__NUXT__?.[nuxtApp._id] : window.__NUXT__
    // TODO: remove/refactor in https://github.com/nuxt/nuxt/issues/25336
    if (__NUXT__) {
      for (const key in __NUXT__) {
        switch (key) {
          case 'data':
          case 'state':
          case '_errors':
            // Preserve reactivity for non-rich payload support
            Object.assign(nuxtApp.payload[key], __NUXT__[key])
            break

          default:
            nuxtApp.payload[key] = __NUXT__[key]
        }
      }
    }
  }

  nuxtApp.hooks = createHooks<RuntimeNuxtHooks>()
  nuxtApp.hook = nuxtApp.hooks.hook

  if (import.meta.server) {
    const runHooks = async (hooks: NuxtHookCallback[], args: any[]) => {
      for (const hook of hooks) {
        await nuxtApp.runWithContext(() => hook(...args))
      }
    }
    const contextCaller = tracingChannelNuxt
      ? (hooks: NuxtHookCallback[], args: any[], name?: string) => hooks.length
          ? traceAsync('nuxt.hook', { name, args }, () => runHooks(hooks, args))
          : runHooks(hooks, args)
      : runHooks
    // Patch callHook to preserve NuxtApp context on server
    // TODO: Refactor after https://github.com/unjs/hookable/issues/74
    nuxtApp.hooks.callHook = (name: any, ...args: any[]) => nuxtApp.hooks.callHookWith(contextCaller, name, args)
  } else if (asyncCallHook) {
    const _callHook = nuxtApp.hooks.callHook
    nuxtApp.hooks.callHook = (name: any, ...args: any[]) => Promise.resolve().then(() => _callHook(name, ...args))
  }

  nuxtApp.callHook = nuxtApp.hooks.callHook

  nuxtApp.provide = (name: string, value: any) => {
    const $name = '$' + name
    defineGetter(nuxtApp, $name, value)
    defineGetter(nuxtApp.vueApp.config.globalProperties, $name, value)
  }

  // Inject $nuxt
  defineGetter(nuxtApp.vueApp, '$nuxt', nuxtApp)
  defineGetter(nuxtApp.vueApp.config.globalProperties, '$nuxt', nuxtApp)

  if (import.meta.client) {
    // Listen to chunk load errors
    if (chunkErrorEvent) {
      window.addEventListener(chunkErrorEvent, (event) => {
        nuxtApp.callHook('app:chunkError', { error: (event as Event & { payload: Error }).payload })
        if (event.payload?.message?.includes('Unable to preload CSS')) {
          event.preventDefault()
        }
      })
    }
    window.useNuxtApp ||= useNuxtApp

    nuxtApp.hooks.hook('app:created', () => { nuxtApp._appCreated = true })

    // Log errors captured when running plugins, in the `app:created` and `app:beforeMount` hooks
    // as well as when mounting the app.
    const unreg = nuxtApp.hook('app:error', (...args) => {
      appDiagnostics.NUXT_E1005({ cause: args.length > 1 ? args : args[0] })
    })
    nuxtApp.hook('app:mounted', unreg)
  }

  // Expose runtime config
  const runtimeConfig = import.meta.server ? options.ssrContext!.runtimeConfig : nuxtApp.payload.config!
  nuxtApp.provide('config', import.meta.dev && (import.meta.client || sharedServerRuntimeConfig) ? wrappedConfig(runtimeConfig) : runtimeConfig)

  return nuxtApp
}

/** @since 3.12.0 */
export function registerPluginHooks (nuxtApp: NuxtApp, plugin: Plugin & ObjectPlugin<any>): void {
  if (plugin.hooks) {
    nuxtApp.hooks.addHooks(plugin.hooks)
  }
}

/** @since 3.0.0 */
export async function applyPlugin (nuxtApp: NuxtApp, plugin: Plugin & ObjectPlugin<any>): Promise<void> {
  if (typeof plugin === 'function') {
    const run = () => nuxtApp.runWithContext(() => plugin(nuxtApp))
    const { provide } = await (import.meta.server && tracingChannelNuxt
      ? traceAsync(
          'nuxt.plugin',
          { plugin: { name: plugin._name, parallel: plugin.parallel, dependsOn: plugin.dependsOn } },
          run,
        )
      : run()
    ) || {}
    if (provide && typeof provide === 'object') {
      for (const key in provide) {
        nuxtApp.provide(key, provide[key])
      }
    }
  }
}

/** @since 3.0.0 */
export async function applyPlugins (nuxtApp: NuxtApp, plugins: Array<Plugin & ObjectPlugin<any>>): Promise<void> {
  if (hasPluginDependencies || hasParallelPlugins) {
    return applyPluginsWithDependencies(nuxtApp, plugins)
  }

  let error: Error | undefined
  const checkIslandEnv = import.meta.server && componentIslands && hasIslandOptOutPlugins

  if (hasPluginHooks) {
    for (const plugin of plugins) {
      if (checkIslandEnv && nuxtApp.ssrContext?.islandContext && plugin.env?.islands === false) { continue }
      registerPluginHooks(nuxtApp, plugin)
    }
  }

  for (const plugin of plugins) {
    if (checkIslandEnv && nuxtApp.ssrContext?.islandContext && plugin.env?.islands === false) { continue }
    try {
      await applyPlugin(nuxtApp, plugin)
    } catch (e) {
      // short circuit if we are not rendering `error.vue`
      if (!nuxtApp.payload.error) { throw e }
      error ||= e as Error
    }
  }

  if (error) { throw nuxtApp.payload.error || error }
}

async function applyPluginsWithDependencies (nuxtApp: NuxtApp, plugins: Array<Plugin & ObjectPlugin<any>>): Promise<void> {
  const resolvedPlugins: Set<string> = new Set()
  const unresolvedPlugins: [Set<string>, Plugin & ObjectPlugin<any>][] = []
  const parallels: Promise<any>[] = []
  let error: Error | undefined
  let promiseDepth = 0

  const checkIslandEnv = import.meta.server && componentIslands && hasIslandOptOutPlugins
  const activePlugins = checkIslandEnv && nuxtApp.ssrContext?.islandContext
    ? plugins.filter(plugin => plugin.env?.islands !== false)
    : plugins

  async function executePlugin (plugin: Plugin & ObjectPlugin<any>) {
    const unresolvedPluginsForThisPlugin = plugin.dependsOn?.filter(name => activePlugins.some(p => p._name === name) && !resolvedPlugins.has(name)) ?? []
    if (unresolvedPluginsForThisPlugin.length > 0) {
      unresolvedPlugins.push([new Set(unresolvedPluginsForThisPlugin), plugin])
    } else {
      const promise = applyPlugin(nuxtApp, plugin).then(async () => {
        if (plugin._name) {
          resolvedPlugins.add(plugin._name)
          await Promise.all(unresolvedPlugins.map(async ([dependsOn, unexecutedPlugin]) => {
            if (dependsOn.has(plugin._name!)) {
              dependsOn.delete(plugin._name!)
              if (dependsOn.size === 0) {
                promiseDepth++
                await executePlugin(unexecutedPlugin)
              }
            }
          }))
        }
      }).catch((e) => {
        // short circuit if we are not rendering `error.vue`
        if (!plugin.parallel && !nuxtApp.payload.error) {
          throw e
        }
        error ||= e
      })

      if (plugin.parallel) {
        parallels.push(promise)
      } else {
        await promise
      }
    }
  }

  if (hasPluginHooks) {
    for (const plugin of activePlugins) {
      registerPluginHooks(nuxtApp, plugin)
    }
  }

  for (const plugin of activePlugins) {
    await executePlugin(plugin)
  }

  await Promise.all(parallels)
  if (promiseDepth) {
    for (let i = 0; i < promiseDepth; i++) {
      await Promise.all(parallels)
    }
  }

  if (error) { throw nuxtApp.payload.error || error }
}

/** @since 3.0.0 */
/* @__NO_SIDE_EFFECTS__ */
export function defineNuxtPlugin<T extends Record<string, unknown>> (plugin: Plugin<T> | ObjectPlugin<T>): Plugin<T> & ObjectPlugin<T> {
  if (typeof plugin === 'function') { return plugin }

  const _name = plugin._name || plugin.name
  delete plugin.name
  return Object.assign(plugin.setup || (() => {}), plugin, { [NuxtPluginIndicator]: true, _name } as const)
}

export const definePayloadPlugin: typeof defineNuxtPlugin = defineNuxtPlugin

/** @since 3.0.0 */
export function isNuxtPlugin (plugin: unknown): plugin is Plugin {
  return typeof plugin === 'function' && NuxtPluginIndicator in plugin
}

/**
 * Ensures that the setup function passed in has access to the Nuxt instance via `useNuxtApp`.
 * @param nuxt A Nuxt instance
 * @param setup The function to call
 * @since 3.0.0
 */
export function callWithNuxt<T extends (...args: any[]) => any> (nuxt: NuxtApp | _NuxtApp, setup: T, args?: Parameters<T>): Promise<ReturnType<T>> {
  const fn: () => ReturnType<T> = () => args ? setup(...args) : setup()
  const nuxtAppCtx = getNuxtAppCtx(nuxt._id)
  if (import.meta.server) {
    unsetForeignInstance(nuxt as NuxtApp)
    return nuxt.vueApp.runWithContext(() => nuxtAppCtx.callAsync(nuxt as NuxtApp, fn))
  } else {
    // In client side we could assume nuxt app is singleton
    nuxtAppCtx.set(nuxt as NuxtApp)
    return nuxt.vueApp.runWithContext(fn)
  }
}

/**
 * Returns the current Nuxt instance.
 *
 * Returns `null` if Nuxt instance is unavailable.
 * @since 3.10.0
 */
export function tryUseNuxtApp (): NuxtApp | null
export function tryUseNuxtApp (id?: string): NuxtApp | null {
  if (import.meta.server && __NUXT_ASYNC_CONTEXT__) {
    const key = id || appId || 'nuxt-app'
    if (hasAsyncContextInstance(key)) {
      const nuxtApp = getNuxtAppCtx(key).tryUse()
      if (nuxtApp) {
        unsetForeignInstance(nuxtApp)
        return nuxtApp
      }
    }
  }

  let nuxtAppInstance
  if (hasInjectionContext()) {
    nuxtAppInstance = getCurrentInstance()?.appContext.app.$nuxt
  }

  nuxtAppInstance ||= getNuxtAppCtx(id).tryUse()

  return nuxtAppInstance || null
}

/**
 * Returns the current Nuxt instance.
 *
 * Throws an error if Nuxt instance is unavailable.
 * @since 3.0.0
 */
export function useNuxtApp (): NuxtApp
export function useNuxtApp (id?: string): NuxtApp {
  // @ts-expect-error internal usage of id
  const nuxtAppInstance = tryUseNuxtApp(id)

  if (!nuxtAppInstance) {
    throw appDiagnostics.NUXT_E1001()
  }

  return nuxtAppInstance
}

/**
 * Whether the current execution context is a component setup rather than a plugin or the app scope.
 *
 * Vapor components have no vdom `getCurrentInstance()`, but their setup runs within a dedicated
 * effect scope distinct from the nuxt app's own scope (which plugins run in), so the scope
 * discriminates the two cases.
 * @internal
 */
export function isInComponentSetup (nuxtApp: NuxtApp): boolean {
  if (getCurrentInstance()) { return true }
  if (!vapor) { return false }
  const scope = getCurrentScope()
  return !!scope && scope !== nuxtApp._scope
}

/** @since 3.0.0 */
/* @__NO_SIDE_EFFECTS__ */
export function useRuntimeConfig (_event?: H3Event<EventHandlerRequest>): RuntimeConfig {
  return useNuxtApp().$config
}

function defineGetter<K extends string | number | symbol, V> (obj: Record<K, V>, key: K, val: V) {
  Object.defineProperty(obj, key, { get: () => val })
}

/** @since 3.0.0 */
export function defineAppConfig<C extends AppConfigInput> (config: C): C {
  return config
}

const loggedKeys = new Set<string>()
function wrappedConfig (runtimeConfig: Record<string, unknown>) {
  if (!import.meta.dev) { return runtimeConfig }
  if (import.meta.server) { return sharedServerRuntimeConfig ? guardedServerConfig(runtimeConfig) : runtimeConfig }
  const keys: string[] = []
  for (const key in runtimeConfig) {
    keys.push(`\`${key}\``)
  }
  const lastKey = keys.pop()
  return new Proxy(runtimeConfig, {
    get (target, p, receiver) {
      if (typeof p === 'string' && p !== 'public' && !(p in target) && !p.startsWith('__v') /* vue check for reactivity, e.g. `__v_isRef` */) {
        if (!loggedKeys.has(p)) {
          loggedKeys.add(p)
          appDiagnostics.NUXT_E1003({ key: p, keys: keys.join(', '), lastKey: lastKey! })
        }
      }
      return Reflect.get(target, p, receiver)
    },
  })
}
