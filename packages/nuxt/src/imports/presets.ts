import type { Import, InlinePreset } from 'unimport'
import { defineUnimportPreset } from 'unimport'

const commonPresets: InlinePreset[] = [
  // vue-demi (mocked)
  defineUnimportPreset({
    from: 'vue-demi',
    imports: [
      'isVue2',
      'isVue3',
    ],
  }),
]

const granularAppPresets: InlinePreset[] = [
  {
    from: '#app/components/nuxt-link',
    imports: ['defineNuxtLink'],
  },
  {
    imports: ['useNuxtApp', 'tryUseNuxtApp', 'defineNuxtPlugin', 'definePayloadPlugin', 'useRuntimeConfig'],
    from: '#app/nuxt',
  },
  {
    // declared globally by `types/app.config.d.ts`
    imports: ['defineAppConfig'],
    from: '#app/nuxt',
    dtsDisabled: true,
  },
  {
    imports: ['useAppConfig', 'updateAppConfig'],
    from: '#app/config',
  },
  {
    imports: ['defineNuxtComponent'],
    from: '#app/composables/component',
  },
  {
    imports: ['useAsyncData', 'useLazyAsyncData', 'useNuxtData', 'refreshNuxtData', 'clearNuxtData', 'createUseAsyncData'],
    from: '#app/composables/asyncData',
  },
  {
    imports: ['useAsyncRouteData'],
    from: '#app/composables/asyncRouteData',
  },
  {
    imports: ['useHydration'],
    from: '#app/composables/hydrate',
  },
  {
    imports: ['callOnce'],
    from: '#app/composables/once',
  },
  {
    imports: ['useState', 'clearNuxtState'],
    from: '#app/composables/state',
  },
  {
    imports: ['clearError', 'createError', 'isNuxtError', 'showError', 'useError'],
    from: '#app/composables/error',
  },
  {
    imports: ['useFetch', 'useLazyFetch', 'createUseFetch'],
    from: '#app/composables/fetch',
  },
  {
    imports: ['defineUseFetchAddon', 'defineUseAsyncDataAddon', { name: 'UseFetchAddonOptions', type: true }, { name: 'UseAsyncDataAddonOptions', type: true }],
    from: '#app/composables/addons',
  },
  {
    imports: ['$fetch'],
    from: '#build/fetch',
  },
  {
    imports: ['useCookie', 'createUseCookie', 'refreshCookie', '$cookie'],
    from: '#app/composables/cookie',
  },
  {
    imports: ['onPrehydrate', 'prerenderRoutes', 'useCspNonce', 'useRequestHeader', 'useRequestHeaders', 'useResponseHeader', 'useRequestEvent', 'useRequestFetch', 'setResponseStatus'],
    from: '#app/composables/ssr',
  },
  {
    imports: ['onNuxtReady'],
    from: '#app/composables/ready',
  },
  {
    imports: ['preloadComponents', 'prefetchComponents', 'preloadRouteComponents'],
    from: '#app/composables/preload',
  },
  {
    imports: ['abortNavigation', 'addRouteMiddleware', 'defineNuxtRouteMiddleware', 'setPageLayout', 'navigateTo', 'useRoute', 'useRouter'],
    from: '#app/composables/router',
  },
  {
    imports: ['isPrerendered', 'loadPayload', 'preloadPayload', 'definePayloadReducer', 'definePayloadReviver'],
    from: '#app/composables/payload',
  },
  {
    imports: ['useLoadingIndicator'],
    from: '#app/composables/loading-indicator',
  },
  {
    imports: ['getAppManifest', 'getRouteRules'],
    from: '#app/composables/manifest',
  },
  {
    imports: ['reloadNuxtApp'],
    from: '#app/composables/chunk',
  },
  {
    imports: ['useRequestURL'],
    from: '#app/composables/url',
  },
  {
    imports: ['usePreviewMode'],
    from: '#app/composables/preview',
  },
  {
    imports: ['useLayout'],
    from: '#app/composables/layout',
  },
  {
    imports: ['useRouteAnnouncer'],
    from: '#app/composables/route-announcer',
  },
  {
    imports: ['useAnnouncer'],
    from: '#app/composables/announcer',
  },
  {
    imports: ['useRuntimeHook'],
    from: '#app/composables/runtime-hook',
  },
  {
    imports: ['useHead', 'useHeadSafe', 'useSeoMeta', 'injectHead'],
    from: '#app/composables/head',
  },
]

// TODO: remove in Nuxt 6, with `RemovedImportsPlugin` and `NUXT_B6006`
/** Removed composables, reported when code still uses them without an import. */
export const removedImports: Import[] = ['useServerHead', 'useServerHeadSafe', 'useServerSeoMeta'].map(name => ({ name, from: '#app' }))

export const scriptsStubsPreset = {
  imports: [
    'useScriptTriggerConsent',
    'useScriptEventPage',
    'useScriptTriggerElement',
    'useScript',
    'useScriptGoogleAnalytics',
    'useScriptPlausibleAnalytics',
    'useScriptCrisp',
    'useScriptClarity',
    'useScriptCloudflareWebAnalytics',
    'useScriptVercelAnalytics',
    'useScriptPostHog',
    'useScriptFathomAnalytics',
    'useScriptMatomoAnalytics',
    'useScriptMixpanelAnalytics',
    'useScriptBingUet',
    'useScriptGoogleTagManager',
    'useScriptGoogleAdsense',
    'useScriptGoogleRecaptcha',
    'useScriptGoogleSignIn',
    'useScriptSegment',
    'useScriptMetaPixel',
    'useScriptXPixel',
    'useScriptTikTokPixel',
    'useScriptIntercom',
    'useScriptHotjar',
    'useScriptStripe',
    'useScriptLemonSqueezy',
    'useScriptVimeoPlayer',
    'useScriptYouTubePlayer',
    'useScriptGoogleMaps',
    'useScriptNpm',
    'useScriptUmamiAnalytics',
    'useScriptSnapchatPixel',
    'useScriptRybbitAnalytics',
    'useScriptDatabuddyAnalytics',
    'useScriptRedditPixel',
    'useScriptPayPal',
    'useScriptGravatar',
    'useScriptAhrefsAnalytics',
    'useScriptLinkedInInsight',
    'useScriptCalendly',
    'useScriptUsercentrics',
    'useScriptSpeedCurve',
  ],
  priority: -1,
  from: '#app/composables/script-stubs',
} satisfies InlinePreset

// This is a separate preset as we'll swap these out for import from `vue-router` itself in `pages` module
const routerPreset = defineUnimportPreset({
  imports: ['onBeforeRouteLeave', 'onBeforeRouteUpdate'],
  from: '#app/composables/router',
})

// vue
const vuePreset = defineUnimportPreset({
  from: 'vue',
  imports: [
    // <script setup>
    'withCtx',
    'withDirectives',
    'withKeys',
    'withMemo',
    'withModifiers',
    'withScopeId',

    // Lifecycle
    'onActivated',
    'onBeforeMount',
    'onBeforeUnmount',
    'onBeforeUpdate',
    'onDeactivated',
    'onErrorCaptured',
    'onMounted',
    'onRenderTracked',
    'onRenderTriggered',
    'onServerPrefetch',
    'onUnmounted',
    'onUpdated',

    // Reactivity
    'computed',
    'customRef',
    'isProxy',
    'isReactive',
    'isReadonly',
    'isRef',
    'markRaw',
    'proxyRefs',
    'reactive',
    'readonly',
    'ref',
    'shallowReactive',
    'shallowReadonly',
    'shallowRef',
    'toRaw',
    'toRef',
    'toRefs',
    'triggerRef',
    'unref',
    'watch',
    'watchEffect',
    'watchPostEffect',
    'watchSyncEffect',
    'onWatcherCleanup',
    'isShallow',

    // effect
    'effect',
    'effectScope',
    'getCurrentScope',
    'onScopeDispose',

    // Component
    'defineComponent',
    'defineAsyncComponent',
    'resolveComponent',
    'getCurrentInstance',
    'h',
    'inject',
    'hasInjectionContext',
    'nextTick',
    'provide',
    'toValue',
    'useModel',
    'useAttrs',
    'useCssModule',
    'useCssVars',
    'useSlots',
    'useTransitionState',
    'useId',
    'useTemplateRef',
    'useShadowRoot',
    'useCssVars',
  ],
})

const vueTypesPreset = defineUnimportPreset({
  from: 'vue',
  type: true,
  imports: [
    'Component',
    'ComponentPublicInstance',
    'ComputedRef',
    'DirectiveBinding',
    'ExtractDefaultPropTypes',
    'ExtractPropTypes',
    'ExtractPublicPropTypes',
    'InjectionKey',
    'PropType',
    'Ref',
    'MaybeRef',
    'MaybeRefOrGetter',
    'ShallowRef',
    'VNode',
    'WritableComputedRef',
  ],
})

// typed as the DOM globals they replace, which a global declaration would conflict with
export const appCompatPresets: InlinePreset[] = [
  {
    imports: ['requestIdleCallback', 'cancelIdleCallback'],
    from: '#app/compat/idle-callback',
    dtsDisabled: true,
  },
  {
    imports: ['setInterval'],
    from: '#app/compat/interval',
    dtsDisabled: true,
  },
]

export const lazyHydrationMacroPreset = [
  {
    imports: ['defineLazyHydrationComponent'],
    from: '#app/composables/lazy-hydration',
  },
]

export const defaultPresets: InlinePreset[] = [
  ...commonPresets,
  ...granularAppPresets,
  routerPreset,
  vuePreset,
  vueTypesPreset,
]
