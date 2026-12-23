import { computed, getCurrentInstance, getCurrentScope, inject, isRef, isShallow, nextTick, onBeforeMount, onScopeDispose, onServerPrefetch, onUnmounted, queuePostFlushCb, ref, shallowRef, toRaw, toRef, toValue, unref, watch } from 'vue'
import type { ComponentInternalInstance, ComputedRef, MaybeRefOrGetter, MultiWatchSources, Ref } from 'vue'
import { hashFunction, hashKey } from '../utils/hash'
import { debounceTick } from '../utils/debounce-tick'
import { untrack } from '../utils/untrack'
import type { NuxtApp } from '../nuxt'
import { useNuxtApp } from '../nuxt'
import { getUserCaller, toArray } from '../utils'
import { clientOnlySymbol } from '../components/client-only'
import type { NuxtError } from './error'
import { createError, isUntrustedError } from './error'
import { onNuxtReady } from './ready'
import { traceAsync } from '../internal/tracing'
import { defineKeyedFunctionFactory } from '../../compiler/runtime'
import { dataDiagnostics } from '../diagnostics/data'
import { applyUseAsyncDataAddons } from './addons'
import type { MergedAddonsExtensions, MergedAddonsOptions, UseAsyncDataAddon } from './addons'

import { neverHydratedSymbol } from './lazy-hydration'
import { onServerPrefetch as markServerPrefetch } from './server-prefetch'

import { asyncDataDefaults, granularCachedData, pendingWhenIdle, purgeCachedData, stripNeverHydratedData, tracingChannelNuxt, vapor } from '#build/nuxt.config.mjs'

export type AsyncDataRequestStatus = 'idle' | 'pending' | 'success' | 'error'

export type _Transform<Input = any, Output = any> = (input: Input) => Output | Promise<Output>

export interface AsyncDataHandlerContext {
  signal: AbortSignal
}

export type AsyncDataMiddleware<ResT = unknown> = (next: () => Promise<ResT>, ctx: AsyncDataHandlerContext) => Promise<ResT>

export type AsyncDataHandler<ResT> = (nuxtApp: NuxtApp, ctx: AsyncDataHandlerContext) => Promise<ResT>

export type PickFrom<T, K extends Array<string>> = KeysOf<T> extends K
  ? T // Nothing to pick; short-circuit so a generic `T` stays resolvable
  : T extends Array<any>
    ? T
    : T extends Record<string, any>
      ? keyof T extends K[number]
        ? T // Exact same keys as the target, skip Pick
        : K[number] extends never
          ? T
          : Pick<T, K[number]>
      : T

export type KeysOf<T> = Array<
  T extends T // Include all keys of union types, not just common keys
    ? keyof T extends string
      ? keyof T
      : never
    : never
>

export type KeyOfRes<Transform extends _Transform> = KeysOf<ReturnType<Transform>>

export type { MultiWatchSources }

export type NoInfer<T> = [T][T extends any ? 0 : never]

export type AsyncDataRefreshCause = 'initial' | 'refresh:hook' | 'refresh:manual' | 'watch'

interface BaseAsyncDataOptions<
  ResT,
  DataT = ResT,
  PickKeys extends KeysOf<DataT> = KeysOf<DataT>,
  DefaultT = undefined,
> {
  /**
   * Whether to fetch on the server side.
   * @default true
   */
  server?: boolean
  /**
   * Whether to resolve the async function after loading the route, instead of blocking client-side navigation
   * @default false
   */
  lazy?: boolean
  /**
   * a factory function to set the default value of the data, before the async function resolves - useful with the `lazy: true` or `immediate: false` options
   */
  default?: () => DefaultT | Ref<DefaultT>
  /**
   * Only pick specified keys in this array from the handler function result.
   * Do not use it along with the `transform` option.
   */
  pick?: PickKeys
  /**
   * Watch reactive sources to auto-refresh when changed
   */
  watch?: MultiWatchSources
  /**
   * When set to false, will prevent the request from firing immediately
   * @default true
   */
  immediate?: boolean
  /**
   * Return data in a deep ref object (it is false by default). It can be set to false to return data in a shallow ref object, which can improve performance if your data does not need to be deeply reactive.
   */
  deep?: boolean
  /**
   * Avoid fetching the same key more than once at a time
   * @default 'cancel'
   */
  dedupe?: 'cancel' | 'defer'
  /**
   * A timeout in milliseconds after which the request will be aborted if it has not resolved yet.
   */
  timeout?: number
  /**
   * Controls whether to run the async function
   * @default true
   */
  enabled?: MaybeRefOrGetter<boolean>
  /**
   * Whether to store resolved data in the Nuxt payload (and therefore serialize it into `__NUXT_DATA__` when server-rendered).
   * When `false`, data fetched on the server is kept out of the payload entirely and the client will refetch
   * after hydration if a component renders it. Pair with lazy hydration (e.g. `hydrate-never`) to avoid
   * hydration mismatches and unnecessary client fetches.
   * @default true
   */
  serialize?: boolean
  /**
   * Functions wrapping the handler; the first entry is the outermost. Call `next()` to continue or throw to abort.
   */
  middleware?: AsyncDataMiddleware<NoInfer<ResT>>[]
}

export interface AsyncDataOptions<
  ResT,
  DataT = ResT,
  PickKeys extends KeysOf<DataT> = KeysOf<DataT>,
  DefaultT = undefined,
> extends BaseAsyncDataOptions<ResT, DataT, PickKeys, DefaultT> {
  /**
   * Provide a function which returns cached data.
   * An `undefined` return value will trigger a fetch, except on the server when this render has already fetched the key.
   * By default, returns:
   * - while hydrating (`nuxtApp.isHydrating`), `nuxtApp.payload.data[key]`
   * - otherwise, on the initial call (`context.cause === 'initial'`), `nuxtApp.static.data[key]`
   * - otherwise, `undefined`
   * Both lookups return a value only for own properties (`Object.hasOwn`).
   * Nuxt only populates `nuxtApp.static.data` when `experimental.payloadExtraction` is enabled.
   */
  getCachedData?: (key: string, nuxtApp: NuxtApp, context: { cause: AsyncDataRefreshCause }) => NoInfer<DataT> | undefined
  /**
   * A function that can be used to alter handler function result after resolving.
   * Do not use it along with the `pick` option.
   */
  transform?: _Transform<ResT, DataT>
}

export interface AsyncDataOptionsWithTransform<
  ResT,
  DataT = ResT,
  PickKeys extends KeysOf<DataT> = KeysOf<DataT>,
  DefaultT = undefined,
> extends BaseAsyncDataOptions<ResT, DataT, PickKeys, DefaultT> {
  /**
   * Provide a function which returns cached data.
   * An `undefined` return value will trigger a fetch, except on the server when this render has already fetched the key.
   * By default, returns:
   * - while hydrating (`nuxtApp.isHydrating`), `nuxtApp.payload.data[key]`
   * - otherwise, on the initial call (`context.cause === 'initial'`), `nuxtApp.static.data[key]`
   * - otherwise, `undefined`
   * Both lookups return a value only for own properties (`Object.hasOwn`).
   * Nuxt only populates `nuxtApp.static.data` when `experimental.payloadExtraction` is enabled.
   */
  getCachedData?: (key: string, nuxtApp: NuxtApp, context: { cause: AsyncDataRefreshCause }) => NoInfer<DataT | undefined>
  /**
   * A function that can be used to alter handler function result after resolving.
   * Do not use it along with the `pick` option.
   */
  transform: _Transform<ResT, DataT>
}

export interface AsyncDataExecuteOptions {
  /**
   * Force a refresh, even if there is already a pending request. Previous requests will
   * not be cancelled, but their result will not affect the data/pending state - and any
   * previously awaited promises will not resolve until this new request resolves.
   */
  dedupe?: 'cancel' | 'defer'

  cause?: AsyncDataRefreshCause

  /** @internal */
  cachedData?: any

  signal?: AbortSignal

  timeout?: number
}

export interface _AsyncData<DataT, ErrorT> {
  data: Ref<DataT>
  pending: Ref<boolean>
  refresh: (opts?: AsyncDataExecuteOptions) => Promise<void>
  execute: (opts?: AsyncDataExecuteOptions) => Promise<void>
  clear: () => void
  error: Ref<ErrorT | undefined>
  status: Ref<AsyncDataRequestStatus>
}

export type AsyncData<Data, Error> = _AsyncData<Data, Error> & Promise<_AsyncData<Data, Error>>

export type AsyncDataWithExtensions<Data, Error, Ext> = _AsyncData<Data, Error> & Ext & Promise<_AsyncData<Data, Error> & Ext>

export type AugmentedAsyncData<Data, Error, Ext> = [keyof Ext] extends [never] ? AsyncData<Data, Error> : AsyncDataWithExtensions<Data, Error, Ext>

// Type of the public-facing `useAsyncData` returned by the factory below.
// Expressed as a callable interface so we can spell out all eight overloads
// without losing them in an inline function expression: oxc's isolated
// declarations dts pipeline can't infer them otherwise.
export type AsyncDataErrorOf<NuxtErrorDataT> = NuxtErrorDataT extends Error | NuxtError ? NuxtErrorDataT : NuxtError<NuxtErrorDataT>
type NuxtErrorFor<NuxtErrorDataT> = AsyncDataErrorOf<NuxtErrorDataT>
type FactoryDataT<FDataT, ResT> = [unknown] extends [FDataT] ? ResT : FDataT
type FactoryDefaultT<FDefaultT, Fallback> = [undefined] extends [FDefaultT] ? Fallback : FDefaultT
type FactoryPickKeys<FPickKeys, PickKeys, DataT> = [Array<never>] extends [FPickKeys] ? PickKeys : FPickKeys & KeysOf<DataT>
export interface UseAsyncData<FResT = unknown, FDataT = unknown, FPickKeys extends KeysOf<FDataT> = never[], FDefaultT = undefined, FAddonOpts = {}, FAddonExt = {}> {
  // Auto-key, opts with transform, default = undefined
  <ResT = FResT, NuxtErrorDataT = unknown, DataT = ResT, PickKeys extends KeysOf<DataT> = KeysOf<DataT>, DefaultT = FactoryDefaultT<FDefaultT, undefined>>(
    handler: AsyncDataHandler<ResT>,
    opts: AsyncDataOptionsWithTransform<ResT, DataT, PickKeys, DefaultT> & FAddonOpts,
  ): AugmentedAsyncData<PickFrom<DataT, PickKeys> | DefaultT, NuxtErrorFor<NuxtErrorDataT> | undefined, FAddonExt>
  // Auto-key, opts with transform, default = DataT
  <ResT = FResT, NuxtErrorDataT = unknown, DataT = ResT, PickKeys extends KeysOf<DataT> = KeysOf<DataT>, DefaultT = FactoryDefaultT<FDefaultT, DataT>>(
    handler: AsyncDataHandler<ResT>,
    opts: AsyncDataOptionsWithTransform<ResT, DataT, PickKeys, DefaultT> & FAddonOpts,
  ): AugmentedAsyncData<PickFrom<DataT, PickKeys> | DefaultT, NuxtErrorFor<NuxtErrorDataT> | undefined, FAddonExt>
  // Auto-key, plain opts, default = undefined
  <ResT = FResT, NuxtErrorDataT = unknown, DataT = FactoryDataT<FDataT, ResT>, PickKeys extends KeysOf<DataT> = KeysOf<DataT>, DefaultT = FactoryDefaultT<FDefaultT, undefined>>(
    handler: AsyncDataHandler<ResT>,
    opts?: AsyncDataOptions<ResT, DataT, PickKeys, DefaultT> & FAddonOpts,
  ): AugmentedAsyncData<PickFrom<DataT, FactoryPickKeys<FPickKeys, PickKeys, DataT>> | DefaultT, NuxtErrorFor<NuxtErrorDataT> | undefined, FAddonExt>
  // Auto-key, plain opts, default = DataT
  <ResT = FResT, NuxtErrorDataT = unknown, DataT = FactoryDataT<FDataT, ResT>, PickKeys extends KeysOf<DataT> = KeysOf<DataT>, DefaultT = FactoryDefaultT<FDefaultT, DataT>>(
    handler: AsyncDataHandler<ResT>,
    opts?: AsyncDataOptions<ResT, DataT, PickKeys, DefaultT> & FAddonOpts,
  ): AugmentedAsyncData<PickFrom<DataT, FactoryPickKeys<FPickKeys, PickKeys, DataT>> | DefaultT, NuxtErrorFor<NuxtErrorDataT> | undefined, FAddonExt>
  // Explicit key, opts with transform, default = undefined
  <ResT = FResT, NuxtErrorDataT = unknown, DataT = ResT, PickKeys extends KeysOf<DataT> = KeysOf<DataT>, DefaultT = FactoryDefaultT<FDefaultT, undefined>>(
    key: MaybeRefOrGetter<string>,
    handler: AsyncDataHandler<ResT>,
    opts: AsyncDataOptionsWithTransform<ResT, DataT, PickKeys, DefaultT> & FAddonOpts,
  ): AugmentedAsyncData<PickFrom<DataT, PickKeys> | DefaultT, NuxtErrorFor<NuxtErrorDataT> | undefined, FAddonExt>
  // Explicit key, opts with transform, default = DataT
  <ResT = FResT, NuxtErrorDataT = unknown, DataT = ResT, PickKeys extends KeysOf<DataT> = KeysOf<DataT>, DefaultT = FactoryDefaultT<FDefaultT, DataT>>(
    key: MaybeRefOrGetter<string>,
    handler: AsyncDataHandler<ResT>,
    opts: AsyncDataOptionsWithTransform<ResT, DataT, PickKeys, DefaultT> & FAddonOpts,
  ): AugmentedAsyncData<PickFrom<DataT, PickKeys> | DefaultT, NuxtErrorFor<NuxtErrorDataT> | undefined, FAddonExt>
  // Explicit key, plain opts, default = undefined
  <ResT = FResT, NuxtErrorDataT = unknown, DataT = FactoryDataT<FDataT, ResT>, PickKeys extends KeysOf<DataT> = KeysOf<DataT>, DefaultT = FactoryDefaultT<FDefaultT, undefined>>(
    key: MaybeRefOrGetter<string>,
    handler: AsyncDataHandler<ResT>,
    opts?: AsyncDataOptions<ResT, DataT, PickKeys, DefaultT> & FAddonOpts,
  ): AugmentedAsyncData<PickFrom<DataT, FactoryPickKeys<FPickKeys, PickKeys, DataT>> | DefaultT, NuxtErrorFor<NuxtErrorDataT> | undefined, FAddonExt>
  // Explicit key, plain opts, default = DataT
  <ResT = FResT, NuxtErrorDataT = unknown, DataT = FactoryDataT<FDataT, ResT>, PickKeys extends KeysOf<DataT> = KeysOf<DataT>, DefaultT = FactoryDefaultT<FDefaultT, DataT>>(
    key: MaybeRefOrGetter<string>,
    handler: AsyncDataHandler<ResT>,
    opts?: AsyncDataOptions<ResT, DataT, PickKeys, DefaultT> & FAddonOpts,
  ): AugmentedAsyncData<PickFrom<DataT, FactoryPickKeys<FPickKeys, PickKeys, DataT>> | DefaultT, NuxtErrorFor<NuxtErrorDataT> | undefined, FAddonExt>
}

export type CreateUseAsyncDataOptions<
  FResT,
  FDataT = FResT,
  FPickKeys extends KeysOf<FDataT> = KeysOf<FDataT>,
  FDefaultT = undefined,
  FAddons extends ReadonlyArray<UseAsyncDataAddon<any, any>> = [],
> = Partial<AsyncDataOptions<FResT, FDataT, FPickKeys, FDefaultT>> & { addons?: FAddons }

export interface CreateUseAsyncData {
  <FResT, FDataT = FResT, FPickKeys extends KeysOf<FDataT> = KeysOf<FDataT>, FDefaultT = undefined, const FAddons extends ReadonlyArray<UseAsyncDataAddon<any, any>> = []>(
    options?:
      | CreateUseAsyncDataOptions<FResT, FDataT, FPickKeys, FDefaultT, FAddons>
      | ((callerOptions: AsyncDataOptions<unknown>) => Partial<AsyncDataOptions<FResT, FDataT, FPickKeys, FDefaultT>>),
  ): UseAsyncData<FResT, FDataT, FPickKeys, FDefaultT, MergedAddonsOptions<FAddons>, MergedAddonsExtensions<FAddons>>
}

/**
 * A factory function to create a custom `useAsyncData` composable with pre-defined default options.
 * @since 4.4.0
 */
export const createUseAsyncData: CreateUseAsyncData = /* @__PURE__ */ defineKeyedFunctionFactory<CreateUseAsyncData>({
  name: 'createUseAsyncData',
  factory: ((options: Record<string, any> | ((callerOptions: Record<string, any>) => Record<string, any>) = {}) => {
    if (typeof options !== 'function' && options.addons?.length) {
      return applyUseAsyncDataAddons(_createUseAsyncData as (options: Record<string, any>) => UseAsyncData, options)
    }
    return _createUseAsyncData(options as Parameters<typeof _createUseAsyncData>[0])
  }) as CreateUseAsyncData,
})

/** @internal */
export function _createUseAsyncData<
  FResT,
  FDataT = FResT,
  FPickKeys extends KeysOf<FDataT> = KeysOf<FDataT>,
  FDefaultT = undefined,
> (options:
  Partial<AsyncDataOptions<FResT, FDataT, FPickKeys, FDefaultT>>
  | ((callerOptions: AsyncDataOptions<unknown>) => Partial<AsyncDataOptions<FResT, FDataT, FPickKeys, FDefaultT>>) = {},
): UseAsyncData<FResT, FDataT, FPickKeys, FDefaultT> {
  {
    /**
     * Provides access to data that resolves asynchronously in an SSR-friendly composable.
     * See {@link https://nuxt.com/docs/5.x/api/composables/use-async-data}
     * @since 3.0.0
     * @param handler An asynchronous function that must return a truthy value (for example, it should not be `undefined` or `null`) or the request may be duplicated on the client side.
     * @param opts customize the behavior of useAsyncData
     */
    function useAsyncData<
      ResT,
      NuxtErrorDataT = unknown,
      DataT = ResT,
      PickKeys extends KeysOf<DataT> = KeysOf<DataT>,
      DefaultT = [undefined] extends [FDefaultT] ? undefined : FDefaultT,
    > (
      handler: AsyncDataHandler<ResT>,
      opts: AsyncDataOptionsWithTransform<ResT, DataT, PickKeys, DefaultT>,
    ): AsyncData<PickFrom<DataT, PickKeys> | DefaultT, (NuxtErrorDataT extends Error | NuxtError ? NuxtErrorDataT : NuxtError<NuxtErrorDataT>) | undefined>
    function useAsyncData<
      ResT,
      NuxtErrorDataT = unknown,
      DataT = ResT,
      PickKeys extends KeysOf<DataT> = KeysOf<DataT>,
      DefaultT = [undefined] extends [FDefaultT] ? DataT : FDefaultT,
    > (
      handler: AsyncDataHandler<ResT>,
      opts: AsyncDataOptionsWithTransform<ResT, DataT, PickKeys, DefaultT>,
    ): AsyncData<PickFrom<DataT, PickKeys> | DefaultT, (NuxtErrorDataT extends Error | NuxtError ? NuxtErrorDataT : NuxtError<NuxtErrorDataT>) | undefined>
    function useAsyncData<
      ResT,
      NuxtErrorDataT = unknown,
      DataT = [unknown] extends [FDataT] ? ResT : FDataT,
      PickKeys extends KeysOf<DataT> = KeysOf<DataT>,
      DefaultT = [undefined] extends [FDefaultT] ? undefined : FDefaultT,
    > (
      handler: AsyncDataHandler<ResT>,
      opts?: AsyncDataOptions<ResT, DataT, PickKeys, DefaultT>,
    ): AsyncData<PickFrom<DataT, [Array<never>] extends [FPickKeys] ? PickKeys : FPickKeys & KeysOf<DataT>> | DefaultT, (NuxtErrorDataT extends Error | NuxtError ? NuxtErrorDataT : NuxtError<NuxtErrorDataT>) | undefined>
    function useAsyncData<
      ResT,
      NuxtErrorDataT = unknown,
      DataT = [unknown] extends [FDataT] ? ResT : FDataT,
      PickKeys extends KeysOf<DataT> = KeysOf<DataT>,
      DefaultT = [undefined] extends [FDefaultT] ? DataT : FDefaultT,
    > (
      handler: AsyncDataHandler<ResT>,
      opts?: AsyncDataOptions<ResT, DataT, PickKeys, DefaultT>,
    ): AsyncData<PickFrom<DataT, [Array<never>] extends [FPickKeys] ? PickKeys : FPickKeys & KeysOf<DataT>> | DefaultT, (NuxtErrorDataT extends Error | NuxtError ? NuxtErrorDataT : NuxtError<NuxtErrorDataT>) | undefined>
    /**
     * Provides access to data that resolves asynchronously in an SSR-friendly composable.
     * See {@link https://nuxt.com/docs/5.x/api/composables/use-async-data}
     * @param key A unique key to ensure that data fetching can be properly de-duplicated across requests.
     * @param handler An asynchronous function that must return a truthy value (for example, it should not be `undefined` or `null`) or the request may be duplicated on the client side.
     * @param opts customize the behavior of useAsyncData
     */
    function useAsyncData<
      ResT,
      NuxtErrorDataT = unknown,
      DataT = ResT,
      PickKeys extends KeysOf<DataT> = KeysOf<DataT>,
      DefaultT = [undefined] extends [FDefaultT] ? undefined : FDefaultT,
    > (
      key: MaybeRefOrGetter<string>,
      handler: AsyncDataHandler<ResT>,
      opts: AsyncDataOptionsWithTransform<ResT, DataT, PickKeys, DefaultT>,
    ): AsyncData<PickFrom<DataT, PickKeys> | DefaultT, (NuxtErrorDataT extends Error | NuxtError ? NuxtErrorDataT : NuxtError<NuxtErrorDataT>) | undefined>
    function useAsyncData<
      ResT,
      NuxtErrorDataT = unknown,
      DataT = ResT,
      PickKeys extends KeysOf<DataT> = KeysOf<DataT>,
      DefaultT = [undefined] extends [FDefaultT] ? DataT : FDefaultT,
    > (
      key: MaybeRefOrGetter<string>,
      handler: AsyncDataHandler<ResT>,
      opts: AsyncDataOptionsWithTransform<ResT, DataT, PickKeys, DefaultT>,
    ): AsyncData<PickFrom<DataT, PickKeys> | DefaultT, (NuxtErrorDataT extends Error | NuxtError ? NuxtErrorDataT : NuxtError<NuxtErrorDataT>) | undefined>
    function useAsyncData<
      ResT,
      NuxtErrorDataT = unknown,
      DataT = [unknown] extends [FDataT] ? ResT : FDataT,
      PickKeys extends KeysOf<DataT> = KeysOf<DataT>,
      DefaultT = [undefined] extends [FDefaultT] ? undefined : FDefaultT,
    > (
      key: MaybeRefOrGetter<string>,
      handler: AsyncDataHandler<ResT>,
      opts?: AsyncDataOptions<ResT, DataT, PickKeys, DefaultT>,
    ): AsyncData<PickFrom<DataT, [Array<never>] extends [FPickKeys] ? PickKeys : FPickKeys & KeysOf<DataT>> | DefaultT, (NuxtErrorDataT extends Error | NuxtError ? NuxtErrorDataT : NuxtError<NuxtErrorDataT>) | undefined>
    function useAsyncData<
      ResT,
      NuxtErrorDataT = unknown,
      DataT = [unknown] extends [FDataT] ? ResT : FDataT,
      PickKeys extends KeysOf<DataT> = KeysOf<DataT>,
      DefaultT = [undefined] extends [FDefaultT] ? DataT : FDefaultT,
    > (
      key: MaybeRefOrGetter<string>,
      handler: AsyncDataHandler<ResT>,
      opts?: AsyncDataOptions<ResT, DataT, PickKeys, DefaultT>,
    ): AsyncData<PickFrom<DataT, [Array<never>] extends [FPickKeys] ? PickKeys : FPickKeys & KeysOf<DataT>> | DefaultT, (NuxtErrorDataT extends Error | NuxtError ? NuxtErrorDataT : NuxtError<NuxtErrorDataT>) | undefined>
    function useAsyncData<
      ResT,
      NuxtErrorDataT = unknown,
      DataT = ResT,
      PickKeys extends KeysOf<DataT> = KeysOf<DataT>,
      DefaultT = undefined,
    > (...args: any[]): AsyncData<PickFrom<DataT, PickKeys>, (NuxtErrorDataT extends Error | NuxtError ? NuxtErrorDataT : NuxtError<NuxtErrorDataT>) | undefined> {
      const autoKey = typeof args[args.length - 1] === 'string' ? args.pop() : undefined
      if (isAsyncDataAutoKeyNeeded(args[0], args[1])) { args.unshift(autoKey) }

      // eslint-disable-next-line prefer-const
      let [_key, _handler, opts = {}] = args as [MaybeRefOrGetter<string>, AsyncDataHandler<ResT>, AsyncDataOptions<ResT, DataT, PickKeys, DefaultT>]
      let keyChanging = false
      /** True if key is a Ref or getter; false for static string. When false, key watcher is skipped. */
      const isKeyReactive = isRef(_key) || typeof _key === 'function'

      // Validate arguments
      const key = (isKeyReactive ? computed(() => toValue(_key)!) : { value: _key }) as { readonly value: string }
      if (!key.value || typeof key.value !== 'string') {
        throw dataDiagnostics.NUXT_E3008()
      }
      if (typeof _handler !== 'function') {
        throw dataDiagnostics.NUXT_E3009()
      }

      const shouldFactoryOptionsOverride = typeof options === 'function'

      // Setup nuxt instance payload
      const nuxtApp = useNuxtApp()

      const factoryOptions = shouldFactoryOptionsOverride ? options(opts as any) : options
      // assign factory defaults
      if (!shouldFactoryOptionsOverride) {
        for (const key in factoryOptions) {
          // factory doesn't have a value set for the key
          if (factoryOptions[key as keyof typeof factoryOptions] === undefined) { continue }
          // opts already has a value set for the key
          if (opts[key as keyof typeof opts] !== undefined) { continue }
          opts[key as keyof typeof opts] = factoryOptions[key as keyof typeof factoryOptions] as any
        }
      }

      if (import.meta.server && stripNeverHydratedData && opts.serialize === undefined && getCurrentInstance() && inject(neverHydratedSymbol, false)) {
        opts = { ...opts, serialize: false }
      }

      const setupInstance = import.meta.client ? getCurrentInstance() : null
      const isHydrating = () => import.meta.client && (nuxtApp.isHydrating === true || isHydratingComponent(nuxtApp, setupInstance))

      opts.server ??= true
      opts.default ??= getDefault as () => DefaultT
      opts.getCachedData ??= getDefaultCachedData

      opts.lazy ??= false
      opts.immediate ??= true
      opts.deep ??= asyncDataDefaults.deep
      opts.dedupe ??= 'cancel'
      opts.enabled ??= true

      // assign overrides from factory
      if (shouldFactoryOptionsOverride) {
        for (const key in factoryOptions) {
          if (factoryOptions[key as keyof typeof factoryOptions] === undefined) { continue }
          opts[key as keyof typeof opts] = factoryOptions[key as keyof typeof factoryOptions] as any
        }
      }

      // check and warn if different defaults/fetcher are provided
      const currentData = nuxtApp._asyncData[key.value]
      if (import.meta.dev && currentData) {
        const warnings: string[] = []
        const values = createHash(_handler, opts)
        if (values.handler !== currentData._hash?.handler) {
          warnings.push(`different handler`)
        }
        for (const opt of ['transform', 'pick', 'getCachedData', 'serialize', 'middleware'] as const) {
          if (values[opt] !== currentData._hash![opt]) {
            warnings.push(`different \`${opt}\` option`)
          }
        }
        if (currentData._default.toString() !== opts.default.toString()) {
          warnings.push(`different \`default\` value`)
        }
        if (opts.deep && isShallow(currentData.data)) {
          warnings.push(`mismatching \`deep\` option`)
        }
        if (warnings.length) {
          const caller = getUserCaller()
          dataDiagnostics.NUXT_E3004({ key: key.value, warnings: warnings.map(w => `- ${w}`).join('\n'), sources: caller ? [`${caller.source}:${caller.line}:${caller.column}`] : undefined })
        }
      }

      let lastEntry: NuxtApp['_asyncData'][string] | undefined
      const getEntry = () => nuxtApp._asyncData[key.value] ?? lastEntry

      function getInitialCachedData (key: string) {
        if (import.meta.client && !nuxtApp.isHydrating && isHydratingComponent(nuxtApp, setupInstance)) {
          const prev = nuxtApp.isHydrating
          nuxtApp.isHydrating = true
          try {
            return opts.getCachedData!(key, nuxtApp, { cause: 'initial' })
          } finally {
            nuxtApp.isHydrating = prev
          }
        }
        return opts.getCachedData!(key, nuxtApp, { cause: 'initial' })
      }

      // Create or use a shared asyncData entity
      function createInitialFetch () {
        const initialFetchOptions: AsyncDataExecuteOptions = { cause: 'initial', dedupe: opts.dedupe }
        const existing = nuxtApp._asyncData[key.value]
        if (!existing?._init) {
          initialFetchOptions.cachedData = getInitialCachedData(key.value)
          nuxtApp._asyncData[key.value] = buildAsyncData(nuxtApp, key.value, _handler, opts, initialFetchOptions.cachedData)
          nuxtApp._asyncData[key.value]!._initialCachedData = initialFetchOptions.cachedData
        } else if (nuxtApp._asyncDataPromises[key.value]) {
          // reuse the cache lookup performed by the first concurrent caller while their fetch is still in flight
          initialFetchOptions.cachedData = existing._initialCachedData
        }
        lastEntry = nuxtApp._asyncData[key.value]
        // otherwise let execute() perform a fresh getCachedData lookup so subscribers that mount
        // after the initial fetch has settled still go through getCachedData (#35116)
        return () => {
          const execOptions = import.meta.client && !('cachedData' in initialFetchOptions) && !nuxtApp.isHydrating && isHydratingComponent(nuxtApp, setupInstance)
            ? { ...initialFetchOptions, cachedData: getInitialCachedData(key.value) }
            : initialFetchOptions
          return nuxtApp._asyncData[key.value]!.execute(execOptions)
        }
      }

      const initialFetch = createInitialFetch()
      let currentKey = key.value
      const asyncData = nuxtApp._asyncData[currentKey]!

      registerAsyncData(asyncData)

      const fetchOnServer = opts.server !== false && nuxtApp.payload.serverRendered

      // vapor components have no vdom instance, but their setup still runs within a
      // dedicated effect scope (distinct from the nuxt app's own scope, which plugins
      // run in) where vue lifecycle hooks can register
      const isWithinVaporComponent = () => {
        if (!vapor || getCurrentInstance()) { return false }
        const scope = getCurrentScope()
        return !!scope && scope !== nuxtApp._scope
      }

      // Server side
      if (import.meta.server && fetchOnServer && opts.immediate) {
        const promise = initialFetch()
        if (getCurrentInstance() || isWithinVaporComponent()) {
          onServerPrefetch(() => promise)
        } else {
          nuxtApp.hook('app:created', async () => { await promise })
        }
      }

      // Client side
      if (import.meta.client) {
        // Setup hook callbacks once per instance
        const instance = setupInstance
        const inComponentSetup = !!instance || isWithinVaporComponent()

        if (fetchOnServer && opts.immediate) {
          markServerPrefetch()
        }
        if (import.meta.dev && !nuxtApp.isHydrating && !nuxtApp._processingMiddleware /* internal flag */ && (!inComponentSetup || instance?.isMounted)) {
          dataDiagnostics.NUXT_E3003()
        }
        if (instance && !instance._nuxtOnBeforeMountCbs) {
          instance._nuxtOnBeforeMountCbs = []
          const cbs = instance._nuxtOnBeforeMountCbs
          onBeforeMount(() => {
            cbs.forEach((cb) => { cb() })
            cbs.splice(0, cbs.length)
          })
          onUnmounted(() => cbs.splice(0, cbs.length))
        }

        const isWithinClientOnly = inComponentSetup && (instance?._nuxtClientOnly || inject(clientOnlySymbol, false))

        const hasServerData = Object.hasOwn(nuxtApp.payload.data, key.value)
        const hasHydratedData = asyncData._initialCachedData !== undefined || (hasServerData && opts.getCachedData === getDefaultCachedData)

        if (fetchOnServer && isHydrating() && (asyncData.error.value || (asyncData.data.value !== undefined && hasHydratedData))) {
          // 1. Hydration (server: true): no fetch
          if (!nuxtApp._asyncDataPromises[key.value]) {
            if (pendingWhenIdle) {
              asyncData.pending.value = false
            }
            asyncData.status.value = asyncData.error.value ? 'error' : 'success'
          }
        } else if (inComponentSetup && ((!isWithinClientOnly && nuxtApp.payload.serverRendered && isHydrating() && (!fetchOnServer || hasServerData)) || opts.lazy) && opts.immediate) {
          // 2. Initial load (server: false): fetch on mounted
          // 3. Initial load or navigation (lazy: true): fetch on mounted
          if (instance) {
            instance._nuxtOnBeforeMountCbs.push(initialFetch)
          } else {
            onBeforeMount(() => { initialFetch() })
          }
        } else if (opts.immediate && asyncData.status.value !== 'success') {
          // 4. Navigation (lazy: false) - or plugin usage: await fetch
          initialFetch()
        }

        function unregister (key: string) {
          const data = toRaw(nuxtApp._asyncData)[key]
          if (data?._deps) {
            data._deps--
            // clean up memory when it no longer is needed
            if (data._deps === 0) {
              data._off()
            }
          }
        }

        // setup watchers/instance
        const hasScope = getCurrentScope()
        const noop = () => {}
        // Key watcher: react immediately to key changes to remount/migrate the async data container deterministically.
        // Skip watch when key is a plain string (not reactive).
        const unsubKeyWatcher = isKeyReactive
          ? watch(key as ComputedRef<string>, (newKey, oldKey) => {
              if ((newKey || oldKey) && newKey !== oldKey) {
                keyChanging = true

                const hadData = nuxtApp._asyncData[oldKey]?.data.value !== undefined
                const wasRunning = nuxtApp._asyncDataPromises[oldKey] !== undefined

                const initialFetchOptions: AsyncDataExecuteOptions = { cause: 'initial', dedupe: opts.dedupe }

                // Ensure destination container exists; read/migrate value BEFORE unregistering the old key.
                if (!nuxtApp._asyncData[newKey]?._init) {
                  // Resolve the new key's cached data before seeding the container, so getCachedData
                  // cannot see the previous key's display-only data as a cache hit for the new key.
                  const cachedData = getInitialCachedData(newKey)
                  if (key.value !== newKey) {
                    return
                  }
                  initialFetchOptions.cachedData = cachedData
                  const initialValue = (oldKey && hadData && cachedData === undefined)
                    ? nuxtApp._asyncData[oldKey]!.data.value as NoInfer<DataT>
                    : cachedData
                  nuxtApp._asyncData[newKey] = buildAsyncData(nuxtApp, newKey, _handler, opts, initialValue)
                  nuxtApp._asyncData[newKey]!._initialCachedData = cachedData
                }

                const prevKey = currentKey
                registerAsyncData(nuxtApp._asyncData[newKey])
                lastEntry = nuxtApp._asyncData[newKey]
                currentKey = newKey

                // Now it's safe to drop the old container.
                if (prevKey) {
                  unregister(prevKey)
                }

                // Trigger the fetch for the new key if needed.
                const keyTriggersExecute = (opts as typeof opts & { _keyTriggersExecute?: boolean })._keyTriggersExecute !== false
                if (keyTriggersExecute && (opts.immediate || hadData || wasRunning)) {
                  nuxtApp._asyncData[newKey].execute(initialFetchOptions)
                }

                // Release the guard after the current flush to avoid overlapping executes.
                queuePostFlushCb(() => {
                  keyChanging = false
                })
              }
            }, { flush: 'sync' })
          : noop

        // Params/deps watcher: keep default (pre) flush to batch multiple mutations into a single execute.
        // This preserves the "non synchronous" behavior covered by tests.
        const unsubParamsWatcher = opts.watch
          ? watch(opts.watch, () => {
              if (keyChanging) { return } // avoid double execute while the key switch is being processed
              nuxtApp._asyncData[key.value]?._execute({ cause: 'watch', dedupe: opts.dedupe })
            })
          : noop

        // Enabled watcher: when `enabled` becomes falsy, cancel any in-flight request
        // (without clearing data). Only needed when `enabled` is reactive (a ref or getter).
        const unsubEnabledWatcher = isRef(opts.enabled) || typeof opts.enabled === 'function'
          ? watch(() => toValue(opts.enabled), (isEnabled) => {
              const entry = nuxtApp._asyncData[key.value]
              if (isEnabled || !entry || !nuxtApp._asyncDataPromises[key.value]) { return }
              entry._abortController?.abort(new DOMException('AsyncData request cancelled by `enabled: false`', 'AbortError'))
              entry._abortController = undefined
              delete nuxtApp._asyncDataPromises[key.value]
              if (pendingWhenIdle) {
                entry.pending.value = false
              }
              entry.status.value = 'idle'
            })
          : noop

        if (hasScope) {
          onScopeDispose(() => {
            unsubKeyWatcher()
            unsubParamsWatcher()
            unsubEnabledWatcher()
            unregister(currentKey)
          })
        }
      }

      const asyncReturn: _AsyncData<ResT, (NuxtErrorDataT extends Error | NuxtError ? NuxtErrorDataT : NuxtError<NuxtErrorDataT>)> = {
        data: writableComputedRef(() => getEntry()?.data as Ref<ResT>, !opts.deep),
        pending: writableComputedRef(() => getEntry()?.pending as Ref<boolean>),
        status: writableComputedRef(() => getEntry()?.status as Ref<AsyncDataRequestStatus>),
        error: writableComputedRef(() => getEntry()?.error as Ref<NuxtErrorDataT extends Error | NuxtError ? NuxtErrorDataT : NuxtError<NuxtErrorDataT>>),
        refresh: (...args) => {
          if (!nuxtApp._asyncData[key.value]?._init) {
            const initialFetch = createInitialFetch()
            return initialFetch()
          }
          return nuxtApp._asyncData[key.value]!.execute(...args)
        },
        execute: (...args) => asyncReturn.refresh(...args),
        clear: () => {
          const entry = nuxtApp._asyncData[key.value]
          if (entry?._abortController) {
            try {
              entry._abortController.abort(new DOMException('AsyncData aborted by user.', 'AbortError'))
            } finally {
              entry._abortController = undefined
            }
          }
          clearNuxtDataByKey(nuxtApp, key.value)
        },
      }

      // Allow directly awaiting on asyncData
      const asyncDataPromise = Promise.resolve(import.meta.client && opts.lazy ? undefined : nuxtApp._asyncDataPromises[key.value]).then(() => asyncReturn) as AsyncData<ResT, (NuxtErrorDataT extends Error | NuxtError ? NuxtErrorDataT : NuxtError<NuxtErrorDataT>)>
      Object.assign(asyncDataPromise, asyncReturn)
      // Allow destructuring without losing promise methods
      Object.defineProperties(asyncDataPromise, {
        then: { enumerable: true, value: asyncDataPromise.then.bind(asyncDataPromise) },
        catch: { enumerable: true, value: asyncDataPromise.catch.bind(asyncDataPromise) },
        finally: { enumerable: true, value: asyncDataPromise.finally.bind(asyncDataPromise) },
      })
      return asyncDataPromise as AsyncData<PickFrom<DataT, PickKeys>, (NuxtErrorDataT extends Error | NuxtError ? NuxtErrorDataT : NuxtError<NuxtErrorDataT>)>
    }

    return useAsyncData as unknown as UseAsyncData<FResT, FDataT, FPickKeys, FDefaultT>
  }
}

export const useAsyncData: UseAsyncData = _createUseAsyncData()

export const useLazyAsyncData: UseAsyncData = _createUseAsyncData({
  lazy: true,
  // @ts-expect-error private property
  _functionName: 'useLazyAsyncData',
})

function writableComputedRef<T> (getter: () => Ref<T>, shallow = false): Ref<T> {
  const forwardedRef = computed({
    get () {
      return getter()?.value
    },
    set (value) {
      const ref = getter()
      if (ref) {
        ref.value = value
      }
    },
  })

  if (shallow) {
    // Give the forwarding ref the same reactivity depth as the ref it forwards to, so
    // `isShallow()` reports correctly and `triggerRef()` on it forces watchers to re-run.
    (forwardedRef as Ref<T> & { __v_isShallow?: boolean }).__v_isShallow = true
  }

  return forwardedRef
}

/**
 * Whether the first argument to a keyed async-data composable is a handler (auto-key needed)
 * rather than an explicit key.
 */
export function isAsyncDataAutoKeyNeeded (keyOrFetcher: string | MaybeRefOrGetter<string> | (() => any), fetcher: (() => any) | unknown): boolean {
  // string key
  if (typeof keyOrFetcher === 'string') {
    return false
  }
  // ref or computed key
  if (typeof keyOrFetcher === 'object' && keyOrFetcher !== null) {
    return false
  }
  // getter key only if it's followed by a getter function
  if (typeof keyOrFetcher === 'function' && typeof fetcher === 'function') {
    return false
  }
  return true
}

/** @internal */
export const _isAutoKeyNeeded = isAsyncDataAutoKeyNeeded

/** @since 3.1.0 */
export function useNuxtData<DataT = any> (key: string): { data: Ref<DataT | undefined> } {
  const nuxtApp = useNuxtApp()

  const data = toRaw(nuxtApp._asyncData)[key]
  if (data) {
    registerAsyncData(data)
    if (getCurrentScope()) {
      onScopeDispose(() => {
        data._deps--
        // clean up memory when it no longer is needed
        if (data._deps === 0) {
          data._off()
        }
      })
    }
  }

  return {
    data: computed({
      get () {
        const data = nuxtApp._asyncData[key]?.data.value
        const payloadData = nuxtApp.payload.data[key]
        return data ?? (Object.hasOwn(nuxtApp.payload.data, key) ? payloadData : undefined)
      },
      set (value) {
        if (nuxtApp._asyncData[key]) {
          nuxtApp._asyncData[key]!.data.value = value
        } else {
          nuxtApp.payload.data[key] = value
        }
      },
    }),
  }
}

/** @since 3.0.0 */
export async function refreshNuxtData (keys?: string | string[]): Promise<void> {
  if (import.meta.server) {
    return Promise.resolve()
  }

  const nuxtApp = useNuxtApp()
  if (nuxtApp.isHydrating) {
    await new Promise<void>(resolve => onNuxtReady(resolve))
  }

  const _keys = keys ? toArray(keys) : undefined
  await nuxtApp.hooks.callHookParallel('app:data:refresh', _keys)
}

/** @since 3.0.0 */
export function clearNuxtData (keys?: string | string[] | ((key: string) => boolean)): void {
  const nuxtApp = useNuxtApp()
  const _allKeys = Object.keys(nuxtApp.payload.data)
  const _keys: string[] = !keys
    ? _allKeys
    : typeof keys === 'function'
      ? _allKeys.filter(keys)
      : toArray(keys)

  for (const key of _keys) {
    clearNuxtDataByKey(nuxtApp, key)
  }
}

function registerAsyncData (data: NonNullable<NuxtApp['_asyncData'][string]>): void {
  if (data._deps++ === 0 && data._init) {
    data._on()
  }
}

function clearNuxtDataByKey (nuxtApp: NuxtApp, key: string): void {
  delete nuxtApp.payload.data[key]
  delete nuxtApp.payload._errors[key]

  if (nuxtApp._asyncData[key]) {
    nuxtApp._asyncData[key]!.data.value = unref(nuxtApp._asyncData[key]!._default())
    nuxtApp._asyncData[key]!.error.value = undefined
    if (pendingWhenIdle) {
      nuxtApp._asyncData[key]!.pending.value = false
    }
    nuxtApp._asyncData[key]!.status.value = 'idle'
    nuxtApp._asyncData[key]!._initialCachedData = undefined
    nuxtApp._asyncData[key]!._handlerSettled = false
  }

  delete nuxtApp._asyncDataPromises[key]
}

function pick (obj: Record<string, any>, keys: string[]) {
  const newObj = {}
  for (const key of keys) {
    (newObj as any)[key] = obj[key]
  }
  return newObj
}

export type CreatedAsyncData<ResT, NuxtErrorDataT = unknown, DataT = ResT, DefaultT = undefined> = Omit<_AsyncData<DataT | DefaultT, (NuxtErrorDataT extends Error | NuxtError ? NuxtErrorDataT : NuxtError<NuxtErrorDataT>)>, 'clear' | 'refresh'> & { _on: () => void, _off: () => void, _hash?: Record<string, string | undefined>, _default: () => unknown, _init: boolean, _handlerSettled: boolean, _deps: number, _execute: (opts?: AsyncDataExecuteOptions) => Promise<void>, _abortController?: AbortController }

function buildAsyncData<
  ResT,
  NuxtErrorDataT = unknown,
  DataT = ResT,
  PickKeys extends KeysOf<DataT> = KeysOf<DataT>,
  DefaultT = undefined,
> (nuxtApp: NuxtApp, key: string, _handler: AsyncDataHandler<ResT>, options: AsyncDataOptions<ResT, DataT, PickKeys, DefaultT>, initialCachedData?: NoInfer<DataT>): CreatedAsyncData<ResT, NuxtErrorDataT, DataT, DefaultT> {
  if (!Object.hasOwn(nuxtApp.payload._errors, key)) {
    nuxtApp.payload._errors[key] = undefined
  }

  const hasCustomGetCachedData = options.getCachedData !== getDefaultCachedData

  // When prerendering, share payload data automatically between requests
  const baseHandler: AsyncDataHandler<ResT> = import.meta.client || !import.meta.prerender || !nuxtApp.ssrContext?.['~sharedPrerenderCache']
    ? _handler
    : (nuxtApp, options) => {
        const value = nuxtApp.ssrContext!['~sharedPrerenderCache']!.get(key)
        if (value) { return value as Promise<ResT> }

        const promise = Promise.resolve().then(() => nuxtApp.runWithContext(() => _handler(nuxtApp, options)))

        nuxtApp.ssrContext!['~sharedPrerenderCache']!.set(key, promise)
        return promise
      }

  const handler: AsyncDataHandler<ResT> = import.meta.server && tracingChannelNuxt
    ? (nuxtApp, opts) => traceAsync(
        'nuxt.data',
        // @ts-expect-error private property
        { key, functionName: options._functionName },
        () => Promise.resolve(baseHandler(nuxtApp, opts)),
      )
    : baseHandler

  const _ref = options.deep ? ref : shallowRef
  const hasCachedData = initialCachedData !== undefined
  let unsubRefreshAsyncData: (() => void) | undefined
  const asyncData: CreatedAsyncData<ResT, NuxtErrorDataT, DataT, DefaultT> = {
    data: _ref(hasCachedData ? initialCachedData : options.default!()) as any,
    pending: pendingWhenIdle ? shallowRef(!hasCachedData) : computed(() => asyncData.status.value === 'pending'),
    error: toRef(nuxtApp.payload._errors, key) as any,
    status: shallowRef('idle'),
    execute: (...args) => {
      const [_opts, newValue = undefined] = args
      const opts = _opts && newValue === undefined && typeof _opts === 'object' ? _opts : {}
      if (import.meta.dev && newValue !== undefined && (!_opts || typeof _opts !== 'object')) {
        dataDiagnostics.NUXT_E3005()
      }
      if (nuxtApp._asyncDataPromises[key]) {
        if ((import.meta.server && opts.cause === 'initial') || (opts.dedupe ?? options.dedupe) === 'defer') {
          return nuxtApp._asyncDataPromises[key]!
        }
      }
      // Avoid fetching same key that is already fetched
      if (granularCachedData || opts.cause === 'initial' || nuxtApp.isHydrating) {
        const cachedData = 'cachedData' in opts ? opts.cachedData : options.getCachedData!(key, nuxtApp, { cause: opts.cause ?? 'refresh:manual' })
        if (cachedData !== undefined) {
          // a subscriber's initial lookup does not supersede a request already in flight
          if (opts.cause !== 'initial' && nuxtApp._asyncDataPromises[key]) {
            asyncData._abortController?.abort(new DOMException('AsyncData request cancelled by cache hit', 'AbortError'))
            asyncData._abortController = undefined
            delete nuxtApp._asyncDataPromises[key]
            if (pendingWhenIdle) {
              asyncData.pending.value = false
            }
          }
          if (options.serialize !== false) {
            nuxtApp.payload.data[key] = cachedData
          }
          asyncData.data.value = cachedData as DataT
          asyncData.error.value = undefined
          asyncData.status.value = 'success'
          return Promise.resolve(cachedData)
        }
      }
      if (import.meta.server && opts.cause === 'initial' && asyncData._handlerSettled) {
        return Promise.resolve(asyncData.data.value as DataT)
      }
      // if is not enabled, the fetch is prevented
      if (toValue(options.enabled) === false) {
        return Promise.resolve(asyncData.data.value)
      }
      if (pendingWhenIdle) {
        asyncData.pending.value = true
      }
      if (asyncData._abortController) {
        asyncData._abortController.abort(new DOMException('AsyncData request cancelled by deduplication', 'AbortError'))
      }
      asyncData._abortController = new AbortController()
      asyncData.status.value = 'pending'
      let cleanupAbort: (() => void) | undefined
      const promise: Promise<ResT | void> = new Promise<ResT>(
        (resolve, reject) => {
          try {
            const timeout = opts.timeout ?? options.timeout
            const { signal: mergedSignal, cleanup } = mergeAbortSignals([asyncData._abortController?.signal, opts?.signal], timeout)
            cleanupAbort = cleanup
            if (mergedSignal.aborted) {
              const reason = mergedSignal.reason
              reject(reason instanceof Error ? reason : new DOMException(String(reason ?? 'Aborted'), 'AbortError'))
              return
            }
            const onAbort = () => {
              const reason = mergedSignal.reason
              reject(reason instanceof Error ? reason : new DOMException(String(reason ?? 'Aborted'), 'AbortError'))
            }
            mergedSignal.addEventListener('abort', onAbort, { once: true })
            // Remove the listener explicitly rather than through the `signal` option: Node 22, and Node 24/26
            // before 24.22/26.9, keep a listener added with `signal` reachable from `mergedSignal` even after
            // removal, and `mergedSignal` can outlive the request (undici's `Request` holds its signal until it
            // is finalized).
            cleanupAbort = () => {
              try {
                mergedSignal.removeEventListener?.('abort', onAbort)
              } finally {
                cleanup?.()
              }
            }

            const ctx: AsyncDataHandlerContext = { signal: mergedSignal }
            let run = () => Promise.resolve(handler(nuxtApp, ctx))
            if (options.middleware?.length) {
              for (let i = options.middleware.length - 1; i >= 0; i--) {
                const middleware = options.middleware[i]!
                const next = run
                run = () => Promise.resolve(middleware(next, ctx))
              }
            }
            return run().then(resolve, reject)
          } catch (err) {
            reject(err)
          }
        })
        .then(async (_result) => {
          // If the promise was replaced or cleared (e.g. by clearNuxtData), skip the update
          if (nuxtApp._asyncDataPromises[key] !== promise) {
            return
          }

          let result = _result as unknown as DataT
          if (options.transform) {
            result = await options.transform(_result)
            if (nuxtApp._asyncDataPromises[key] !== promise) {
              return
            }
          }
          if (options.pick) {
            result = pick(result as any, options.pick) as DataT
          }

          if (import.meta.dev && import.meta.server && typeof result === 'undefined') {
            const caller = getUserCaller()
            // @ts-expect-error private property
            dataDiagnostics.NUXT_E3006({ fn: options._functionName || 'useAsyncData', sources: caller ? [`${caller.source}:${caller.line}:${caller.column}`] : undefined })
          }

          if (options.serialize !== false) {
            nuxtApp.payload.data[key] = result
          }

          asyncData._handlerSettled = true
          asyncData.data.value = result
          asyncData.error.value = undefined
          asyncData.status.value = 'success'
        })
        .catch((error: any) => {
          // If the promise was replaced or cleared (e.g. by clearNuxtData), do not update the asyncData
          if (nuxtApp._asyncDataPromises[key] !== promise) {
            return nuxtApp._asyncDataPromises[key]
          }

          // If the asyncData was explicitly aborted internally (dedupe or clear), we do not update the asyncData
          if (asyncData._abortController?.signal.aborted) {
            return
          }

          // if the asyncData was explicitly aborted by user, we set it back to idle state
          if (typeof DOMException !== 'undefined' && error instanceof DOMException && error.name === 'AbortError') {
            asyncData.status.value = 'idle'
            return
          }

          const masked = import.meta.server && !import.meta.dev && isUntrustedError(error)
          if (masked && !hasStatus(error)) {
            nuxtApp.ssrContext?.['~captureError']?.(error)
          }
          asyncData._handlerSettled = true
          asyncData.error.value = (masked
            ? createError({ status: 500, statusText: 'Internal Server Error' })
            : createError<NuxtErrorDataT>(error)) as (NuxtErrorDataT extends Error | NuxtError ? NuxtErrorDataT : NuxtError<NuxtErrorDataT>)
          asyncData.data.value = unref(options.default!())
          asyncData.status.value = 'error'
        })
        .finally(() => {
          try {
            cleanupAbort?.()
          } catch {
            // ignore errors from custom/mocked signal cleanup
          }

          // Only clean up if this promise is still the current one
          if (nuxtApp._asyncDataPromises[key] === promise) {
            asyncData._abortController = undefined
            delete nuxtApp._asyncDataPromises[key]
            if (pendingWhenIdle) {
              asyncData.pending.value = false
            }
          }
        })
      nuxtApp._asyncDataPromises[key] = promise
      return nuxtApp._asyncDataPromises[key]!
    },
    _execute: debounceTick((...args) => asyncData.execute(...args)),
    _default: options.default!,
    _deps: 0,
    _init: true,
    _handlerSettled: false,
    _hash: import.meta.dev ? createHash(_handler, options) : undefined,
    _on: () => {
      unsubRefreshAsyncData ??= nuxtApp.hook('app:data:refresh', async (keys) => {
        if (!keys || keys.includes(key)) {
          await asyncData.execute({ cause: 'refresh:hook' })
        }
      })
    },
    _off: () => {
      unsubRefreshAsyncData?.()
      unsubRefreshAsyncData = undefined
      // a newer entry may already own this key, for example when `useNuxtData` kept this one
      // alive until after the next page registered the key again - leave that entry alone
      if (toRaw(nuxtApp._asyncData)[key] !== asyncData) {
        return
      }
      asyncData._init = false
      if (nuxtApp._asyncDataPromises[key]) {
        untrack(() => {
          asyncData._abortController?.abort(new DOMException('AsyncData request cancelled by unmount', 'AbortError'))
          delete nuxtApp._asyncDataPromises[key]
          // the rejection handler bails out once the promise is detached, so settle the state here
          if (asyncData.status.value === 'pending') {
            asyncData.status.value = 'idle'
          }
          if (pendingWhenIdle) {
            asyncData.pending.value = false
          }
        })
      }
      // TODO: disable in v4 in favour of custom caching strategies
      if (purgeCachedData && !hasCustomGetCachedData) {
        nextTick(() => {
          if (asyncData._deps > 0) {
            return
          }
          asyncData.execute = () => Promise.resolve()
          if (toRaw(nuxtApp._asyncData)[key] === asyncData) {
            clearNuxtDataByKey(nuxtApp, key)
            delete nuxtApp._asyncData[key]
          }
        })
      }
    },
  }

  return asyncData
}

// Used to get default values
const getDefault = () => undefined

function hasStatus (error: unknown): boolean {
  const { status, statusCode } = (error ?? {}) as { status?: unknown, statusCode?: unknown }
  return typeof status === 'number' || typeof statusCode === 'number'
}

// Vue assigns `vnode.el` before setup when hydrating from SSR HTML, including after app hydration (lazy hydration, async components).
function isHydratingComponent (nuxtApp: NuxtApp, instance: ComponentInternalInstance | null) {
  return !!nuxtApp.payload.serverRendered && !!instance && !instance.isMounted && !instance.isUnmounted && !!instance.vnode.el
}

const getDefaultCachedData: AsyncDataOptions<any>['getCachedData'] = (key, nuxtApp, ctx) => {
  if (nuxtApp.isHydrating) {
    return Object.hasOwn(nuxtApp.payload.data, key) ? nuxtApp.payload.data[key] : undefined
  }

  if (ctx.cause === 'initial') {
    return Object.hasOwn(nuxtApp.static.data, key) ? nuxtApp.static.data[key] : undefined
  }
}

function createHash (_handler: AsyncDataHandler<unknown>, options: Partial<Record<keyof AsyncDataOptions<any>, unknown>>) {
  return {
    handler: hashFunction(_handler),
    transform: options.transform ? hashFunction(options.transform as (...args: any[]) => any) : undefined,
    pick: options.pick ? hashKey(options.pick) : undefined,
    getCachedData: options.getCachedData ? hashFunction(options.getCachedData as (...args: any[]) => any) : undefined,
    serialize: String(options.serialize ?? true),
    middleware: (options.middleware as Array<(...args: any[]) => any> | undefined)?.map(fn => hashFunction(fn)).join(',') || undefined,
  }
}
function mergeAbortSignals (signals: Array<AbortSignal | null | undefined>, timeout?: number): { signal: AbortSignal, cleanup?: () => void } {
  const list = signals.filter(s => !!s)
  if (typeof timeout === 'number' && timeout >= 0) {
    const timeoutSignal = AbortSignal.timeout?.(timeout)
    if (timeoutSignal) { list.push(timeoutSignal) }
  }

  if (list.length === 1) {
    return { signal: list[0]! }
  }

  // Use native if available
  if (AbortSignal.any) {
    return { signal: AbortSignal.any(list) }
  }

  // Polyfill
  const controller = new AbortController()

  for (const sig of list) {
    if (sig.aborted) {
      const reason = sig.reason ?? new DOMException('Aborted', 'AbortError')
      try {
        controller.abort(reason)
      } catch {
        controller.abort()
      }
      return { signal: controller.signal }
    }
  }

  const onAbort = () => {
    const abortedSignal = list.find(s => s.aborted)
    const reason = abortedSignal?.reason ?? new DOMException('Aborted', 'AbortError')
    try {
      controller.abort(reason)
    } catch {
      controller.abort()
    }
  }

  const attached: AbortSignal[] = []
  const cleanup = () => {
    for (const sig of attached) {
      try {
        sig.removeEventListener?.('abort', onAbort)
      } catch {
        // ignore errors from custom/mocked signal cleanup
      }
    }
  }
  try {
    for (const sig of list) {
      sig.addEventListener?.('abort', onAbort, { once: true })
      attached.push(sig)
    }
  } catch (err) {
    cleanup()
    throw err
  }

  return { signal: controller.signal, cleanup }
}
