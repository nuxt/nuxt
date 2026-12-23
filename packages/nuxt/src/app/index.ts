import type { _NuxtAugmentsAnchor } from './types/augments'
// re-export so the side-effect import survives tree-shaking.
export type { _NuxtAugmentsAnchor as _NuxtAugments }

export { applyPlugin, applyPlugins, callWithNuxt, createNuxtApp, defineAppConfig, defineNuxtPlugin, definePayloadPlugin, isNuxtPlugin, registerPluginHooks, tryUseNuxtApp, useNuxtApp, useRuntimeConfig } from './nuxt'
export type { CreateOptions, DevServerLog, NuxtApp, NuxtPayload, NuxtPluginIndicator, NuxtSSRContext, ObjectPlugin, Plugin, PluginEnvContext, PluginMeta, ResolvedPluginMeta, RuntimeNuxtHooks } from './nuxt'

// eslint-disable-next-line @typescript-eslint/no-deprecated
export { defineNuxtComponent, useAsyncData, useLazyAsyncData, useAsyncRouteData, defineUseFetchAddon, defineUseAsyncDataAddon, useNuxtData, refreshNuxtData, clearNuxtData, useHydration, callOnce, useState, clearNuxtState, clearError, createError, isNuxtError, showError, useError, useFetch, useLazyFetch, useCookie, createUseCookie, refreshCookie, $cookie, onPrehydrate, prerenderRoutes, useRequestHeader, useRequestHeaders, useRequestEvent, useRequestFetch, setResponseStatus, useResponseHeader, onNuxtReady, abortNavigation, addRouteMiddleware, defineNuxtRouteMiddleware, onBeforeRouteLeave, onBeforeRouteUpdate, setPageLayout, navigateTo, useRoute, useRouter, preloadComponents, prefetchComponents, preloadRouteComponents, isPrerendered, loadPayload, preloadPayload, definePayloadReducer, definePayloadReviver, getAppManifest, getRouteRules, reloadNuxtApp, useRequestURL, usePreviewMode, useLayout, useLoadingIndicator, useRouteAnnouncer, useAnnouncer, useHead, useHeadSafe, useSeoMeta, injectHead, useRuntimeHook } from './composables/index'
export type { AddRouteMiddlewareOptions, AnnouncerPoliteness, AsyncData, AsyncDataWithExtensions, AugmentedAsyncData, AsyncDataMiddleware, AsyncDataHandlerContext, UseFetchAddon, UseAsyncDataAddon, UseFetchAddonOptions, UseAsyncDataAddonOptions, AsyncDataAddonInstance, MergedAddonsExtensions, UseAsyncData, KeysOf, PickFrom, DeclaredUseFetch, UseFetch, RemovedRouterMethods, LayoutName, LoadingIndicator, LoadingIndicatorOpts, AsyncDataOptions, AsyncDataRequestStatus, AsyncRouteDataHandler, AsyncRouteDataHandlerContext, AsyncRouteDataOptions, CookieOptions, CookieRef, CookieSerializer, UseCookie, UseCookieOptions, $Cookie, AnyServerRouteMethod, AvailableServerRouteMethod, ServerRouteMethod, ServerRouteMethods, FetchResult, TypedFetchOptions, FetchOptions, NuxtAnnouncer, NuxtAnnouncerOpts, NuxtAppManifest, NuxtAppManifestMeta, NuxtError, OnNuxtReadyOptions, Politeness, ReloadNuxtAppOptions, NuxtRequestEvent, RouteMiddleware, TypedFetch, TypedFetchRequest, TypedServerError, TypedServerResponse, UseFetchOptions, $Fetch } from './composables/index'

export { defineNuxtLink } from './components/index'
export type { NuxtLinkOptions, NuxtLinkProps, NuxtLinkSlotProps, NuxtTimeProps } from './components/index'
export { getIslandHash, serializeIslandProps } from './island-hash'
export { hashKey } from './utils/hash'
export { _getAppConfig, updateAppConfig, useAppConfig } from './config'
export { cancelIdleCallback, requestIdleCallback } from './compat/idle-callback'
export type { NuxtAppLiterals, NuxtIslandContext, NuxtIslandResponse, NuxtRenderChunkContext, NuxtRenderCloseContext, NuxtRenderDocumentContext, NuxtRenderHTMLContext, NuxtRenderRouteContext, SerializedErrorCause } from './types'
export type { JsonPrimitive, NonJsonPrimitive, Serialize, SerializeObject, SerializeTuple } from './types/serialize'
export type { AnyHTTPMethod, DynamicParam, Endpoint, HTTPMethod, TypedFetchErrorBody, TypedFetchMethods, TypedFetchRequestBody, TypedFetchRequestHeaders, TypedFetchRequestQuery, TypedFetchRequires, TypedFetchResponseBody, TypedFetchResponseHeaders, ValidFetchInput, WildcardParam } from 'fetchdts'
export type { PageMeta, NuxtPageProps, NuxtLayouts, PageValidateResult } from '../pages/runtime/index'

export const isVue2 = false
export const isVue3 = true
