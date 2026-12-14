import process from 'node:process'
import { resolve } from 'pathe'
import { defu } from 'defu'
import type { AppHeadMetaObject, NuxtAppConfig, NuxtOptions, ViewTransitionOptions } from '@nuxt/schema'

import { optionsDiagnostics } from '../diagnostics.ts'
import { assign, bool, isObject, isPlainObject, objectOrEmpty, string, withDefaults } from '../validate.ts'
import type { RawConfig } from '../validate.ts'

export type AppOptions = Pick<NuxtOptions, 'vue' | 'app' | 'spaLoadingTemplate' | 'plugins' | 'css' | 'unhead' | 'runtimeConfig'>

export function resolveApp (input: RawConfig, resolved: Pick<NuxtOptions, 'dev' | 'srcDir' | 'buildId'> & { compatibilityVersion: number }): AppOptions {
  const app = resolveAppNamespace(input.app, objectOrEmpty(input.experimental).viewTransition, resolved.dev)
  return {
    vue: resolveVue(input.vue, resolved.compatibilityVersion),
    app,
    spaLoadingTemplate: typeof input.spaLoadingTemplate === 'string'
      ? resolve(resolved.srcDir, input.spaLoadingTemplate)
      : typeof input.spaLoadingTemplate === 'boolean' ? input.spaLoadingTemplate : null,
    plugins: input.plugins === undefined ? [] : input.plugins,
    css: Array.isArray(input.css) ? input.css.filter((item: unknown) => typeof item === 'string') : [],
    unhead: resolveUnhead(input.unhead, resolved.compatibilityVersion),
    runtimeConfig: resolveRuntimeConfig(input.runtimeConfig, app, resolved.buildId),
  }
}

/**
 * Whether the options are the `{ base, includeAbsolute, tags }` form, as `@vue/compiler-sfc` tells them
 * apart from a map of tags to attributes.
 */
function isStructuredAssetUrls (value: unknown): value is Record<string, unknown> {
  if (!isPlainObject(value)) {
    return false
  }
  const values = Object.values(value)
  return values.length > 0 && !values.some(Array.isArray)
}

function resolveVue (value: unknown, compatibilityVersion: number): NuxtOptions['vue'] {
  const vue = objectOrEmpty(value)
  return assign(withDefaults(value, {
    transformAssetUrls: defaultTransformAssetUrls(),
    compilerOptions: {},
    propsDestructure: true,
    config: {},
  }), {
    ...isStructuredAssetUrls(vue.transformAssetUrls) && {
      transformAssetUrls: {
        ...vue.transformAssetUrls,
        tags: withDefaults(vue.transformAssetUrls.tags, defaultTransformAssetUrls()),
      },
    },
    runtimeCompiler: bool('vue.runtimeCompiler', vue.runtimeCompiler, false),
    // Options API support is compiled out of the client bundle from v5 onwards.
    optionsApi: bool('vue.optionsApi', vue.optionsApi, compatibilityVersion < 5),
    vapor: bool('vue.vapor', vue.vapor, false),
  })
}

export function defaultTransformAssetUrls (): NuxtOptions['vue']['transformAssetUrls'] {
  return {
    video: ['src', 'poster'],
    source: ['src'],
    img: ['src'],
    image: ['xlink:href', 'href'],
    use: ['xlink:href', 'href'],
  }
}

type NormalizedMetaObject = Required<Pick<AppHeadMetaObject, 'meta' | 'link' | 'style' | 'script' | 'noscript'>>

function resolveAppNamespace (value: unknown, experimentalViewTransition: unknown, dev: boolean): NuxtOptions['app'] {
  const app = objectOrEmpty(value)

  const buildAssetsDir = typeof app.buildAssetsDir === 'string' ? app.buildAssetsDir : (process.env.NUXT_APP_BUILD_ASSETS_DIR || '/_nuxt/')
  const rootId = app.rootId === false ? false : string('app.rootId', app.rootId, '__nuxt')
  const teleportId = app.teleportId === false ? false : string('app.teleportId', app.teleportId, 'teleports')

  return assign(withDefaults(value, {
    layoutTransition: false,
    pageTransition: false,
    keepalive: false,
    spaLoaderAttrs: { id: '__nuxt-loader' },
  }), {
    baseURL: typeof app.baseURL === 'string' ? app.baseURL : (process.env.NUXT_APP_BASE_URL || '/'),
    // normalised so consumers can compare it directly against request paths
    buildAssetsDir: buildAssetsDir.replace(/^\/?/, '/').replace(/\/?$/, '/'),
    cdnURL: dev ? '' : (process.env.NUXT_APP_CDN_URL || (typeof app.cdnURL === 'string' ? app.cdnURL : '')),
    head: resolveHead(app.head),
    viewTransition: resolveViewTransition(app.viewTransition, experimentalViewTransition),
    rootId,
    rootTag: string('app.rootTag', app.rootTag, 'div'),
    rootAttrs: defu(app.rootAttrs, { id: rootId === false ? undefined : rootId }),
    teleportTag: string('app.teleportTag', app.teleportTag, 'div'),
    teleportId,
    teleportAttrs: defu(app.teleportAttrs, { id: teleportId === false ? undefined : teleportId }),
    spaLoaderTag: string('app.spaLoaderTag', app.spaLoaderTag, 'div'),
  })
}

function resolveHead (value: unknown): NuxtAppConfig['head'] & NormalizedMetaObject {
  const head: NuxtAppConfig['head'] & NormalizedMetaObject = defu(objectOrEmpty(value), {
    meta: [],
    link: [],
    style: [],
    script: [],
    noscript: [],
  } satisfies NormalizedMetaObject)

  // provides default charset and viewport if not set
  if (!head.meta.find(m => m?.charset)?.charset) {
    head.meta.unshift({ charset: head.charset || 'utf-8' })
  }
  if (!head.meta.find(m => m?.name === 'viewport')?.content) {
    head.meta.unshift({ name: 'viewport', content: head.viewport || 'width=device-width, initial-scale=1' })
  }

  head.meta = head.meta.filter(Boolean)
  head.link = head.link.filter(Boolean)
  head.style = head.style.filter(Boolean)
  head.script = head.script.filter(Boolean)
  head.noscript = head.noscript.filter(Boolean)

  return head
}

function resolveViewTransition (value: unknown, experimentalValue: unknown): ViewTransitionOptions {
  const options: Partial<ViewTransitionOptions> = {
    enabled: value === 'always' || typeof value === 'boolean'
      ? value
      : isObject(value) && 'enabled' in value ? value.enabled : undefined,
    types: isObject(value) && 'types' in value ? value.types : undefined,
  }
  if (options.enabled !== undefined && options.types !== undefined) {
    return options as ViewTransitionOptions
  }

  const experimental = experimentalValue ?? { enabled: false }
  const fallback: Partial<ViewTransitionOptions> = typeof experimental === 'object' ? experimental : { enabled: experimental as ViewTransitionOptions['enabled'] }
  return {
    enabled: options.enabled ?? fallback.enabled!,
    types: options.types ?? fallback.types,
  }
}

function resolveUnhead (value: unknown, compatibilityVersion: number): NuxtOptions['unhead'] {
  const unhead = objectOrEmpty(value)
  let legacy = typeof unhead.legacy === 'boolean' ? unhead.legacy : false
  if (compatibilityVersion >= 5) {
    if (legacy) {
      optionsDiagnostics.NUXT_B5013()
    }
    legacy = false
  }
  return assign(withDefaults(value, { vite: {} }), {
    legacy,
    renderSSRHeadOptions: {
      omitLineBreaks: true,
      ...typeof unhead.renderSSRHeadOptions === 'object' ? unhead.renderSSRHeadOptions : {},
    },
  })
}

function resolveRuntimeConfig (value: unknown, app: unknown, buildId: string): NuxtOptions['runtimeConfig'] {
  const { baseURL, buildAssetsDir, cdnURL } = objectOrEmpty(app)
  return mergeRuntimeConfig(isObject(value) ? value : {}, {
    appSecret: '',
    public: {},
    app: {
      buildId,
      baseURL,
      buildAssetsDir,
      cdnURL,
    },
  } as NuxtOptions['runtimeConfig'])
}

/**
 * Merge a configured `runtimeConfig` value into its defaults. `undefined` values become empty strings,
 * explicit `null` values are kept, and `public` and the `app` values fall back to their defaults.
 */
export function mergeRuntimeConfig (value: Record<string, any>, defaults: NuxtOptions['runtimeConfig']): NuxtOptions['runtimeConfig'] {
  const merged = defu(withFallbackValues(value), defaults) as Record<string, any>
  restoreNullValues(merged, value)
  if (!isObject(merged.public)) {
    merged.public = defaults.public
  }
  if (!isObject(merged.app)) {
    merged.app = defaults.app
  } else {
    merged.app.buildId ??= defaults.app.buildId
    merged.app.baseURL ??= defaults.app.baseURL
    merged.app.buildAssetsDir ??= defaults.app.buildAssetsDir
    merged.app.cdnURL ??= defaults.app.cdnURL
  }
  return merged as NuxtOptions['runtimeConfig']
}

function restoreNullValues (target: Record<string, any>, source: Record<string, any>) {
  for (const key in source) {
    if (key === '__proto__' || (key === 'constructor' && source[key] !== null)) {
      continue
    }
    if (source[key] === null) {
      target[key] = null
    } else if (isObject(source[key]) && isObject(target[key])) {
      restoreNullValues(target[key], source[key])
    }
  }
}

function withFallbackValues (value: Record<string, any>): Record<string, any> {
  const copy: Record<string, any> = Array.isArray(value) ? [] : isPlainObject(value) ? {} : value
  for (const key in value) {
    const entry = value[key]
    copy[key] = entry === undefined
      ? ''
      : Array.isArray(entry) || isPlainObject(entry) ? withFallbackValues(entry) : entry
  }
  return copy
}
