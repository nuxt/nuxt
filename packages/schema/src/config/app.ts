import process from 'node:process'
import { defu } from 'defu'
import { resolve } from 'pathe'
import { booleanOr, defineResolvers } from '../utils/definition.ts'
import { schemaDiagnostics } from '../diagnostics.ts'
import type { AppHeadMetaObject } from '../types/head.ts'
import type { NuxtAppConfig, ViewTransitionOptions } from '../types/config.ts'

function isPlainObject (value: unknown): value is Record<string, unknown> {
  if (!value || typeof value !== 'object') {
    return false
  }
  const prototype = Object.getPrototypeOf(value)
  return prototype === Object.prototype || prototype === null
}

function withDefaultTags (value: unknown) {
  const tags: Record<string, string[]> = {
    video: ['src', 'poster'],
    source: ['src'],
    img: ['src'],
    image: ['xlink:href', 'href'],
    use: ['xlink:href', 'href'],
  }
  if (value === undefined) {
    return tags
  }
  if (!value || typeof value !== 'object') {
    return value
  }
  const result = (isPlainObject(value) ? { ...value } : value) as Record<string, unknown>
  for (const key in tags) {
    if (result[key] === undefined) {
      result[key] = tags[key]
    }
  }
  return result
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

export default defineResolvers({
  vue: {
    transformAssetUrls: {
      $resolve: val => (isStructuredAssetUrls(val) ? { ...val, tags: withDefaultTags(val.tags) } : withDefaultTags(val)) as never,
    },
    compilerOptions: {},
    runtimeCompiler: booleanOr(false),
    optionsApi: {
      async $resolve (val, get) {
        if (typeof val === 'boolean') { return val }
        // Options API support is compiled out of the client bundle from v5 onwards.
        return (await get('future.compatibilityVersion')) < 5
      },
    },

    /**
     * Enable experimental support for Vue Vapor Mode (requires Vue 3.6+).
     *
     * This installs Vue's `vaporInteropPlugin` so that vapor components (SFCs using
     * `<script setup vapor>` or `<template vapor>`) can be used alongside regular
     * VDOM components.
     * @see [Vue Vapor Mode release notes](https://github.com/vuejs/core/releases/tag/v3.6.0-rc.1)
     */
    vapor: booleanOr(false),
    propsDestructure: true,

    config: {},
  },
  app: {
    baseURL: {
      $resolve: (val) => {
        if (typeof val === 'string') {
          return val
        }
        return process.env.NUXT_APP_BASE_URL || '/'
      },
    },
    buildAssetsDir: {
      $resolve: (val) => {
        const dir = typeof val === 'string' ? val : (process.env.NUXT_APP_BUILD_ASSETS_DIR || '/_nuxt/')
        // normalised so consumers can compare it directly against request paths
        return dir.replace(/^\/?/, '/').replace(/\/?$/, '/')
      },
    },

    cdnURL: {
      $resolve: async (val, get) => {
        if (await get('dev')) {
          return ''
        }
        return process.env.NUXT_APP_CDN_URL || (typeof val === 'string' ? val : '')
      },
    },

    head: {
      $resolve: (_val) => {
        const val: Partial<NuxtAppConfig['head']> = _val && typeof _val === 'object' ? _val : {}

        type NormalizedMetaObject = Required<Pick<AppHeadMetaObject, 'meta' | 'link' | 'style' | 'script' | 'noscript'>>

        const resolved: NuxtAppConfig['head'] & NormalizedMetaObject = defu(val, {
          meta: [],
          link: [],
          style: [],
          script: [],
          noscript: [],
        } satisfies NormalizedMetaObject)

        // provides default charset and viewport if not set
        if (!resolved.meta.find(m => m?.charset)?.charset) {
          resolved.meta.unshift({ charset: resolved.charset || 'utf-8' })
        }
        if (!resolved.meta.find(m => m?.name === 'viewport')?.content) {
          resolved.meta.unshift({ name: 'viewport', content: resolved.viewport || 'width=device-width, initial-scale=1' })
        }

        resolved.meta = resolved.meta.filter(Boolean)
        resolved.link = resolved.link.filter(Boolean)
        resolved.style = resolved.style.filter(Boolean)
        resolved.script = resolved.script.filter(Boolean)
        resolved.noscript = resolved.noscript.filter(Boolean)

        return resolved
      },
    },
    layoutTransition: false,
    pageTransition: false,
    viewTransition: {
      $resolve: async (val, get) => {
        const isEnabled = (val === 'always' || typeof val === 'boolean')
        const hasEnabled = val && typeof val === 'object' && 'enabled' in val
        const hasTypes = val && typeof val === 'object' && 'types' in val

        const appOptions: Partial<ViewTransitionOptions> = {
          enabled: isEnabled ? val : (hasEnabled ? val.enabled as ViewTransitionOptions['enabled'] : undefined),
          types: hasTypes ? val.types as ViewTransitionOptions['types'] : undefined,
        }

        if (appOptions.enabled !== undefined && appOptions.types !== undefined) {
          return appOptions as ViewTransitionOptions
        }

        const _configOptions = await get('experimental').then(e => e.viewTransition) ?? { enabled: false }
        const configOptions = typeof _configOptions === 'object' ? _configOptions : { enabled: _configOptions }

        return {
          enabled: appOptions.enabled ?? configOptions.enabled,
          types: appOptions.types ?? configOptions.types,
        }
      },
    },
    keepalive: false,
    rootId: {
      $resolve: val => val === false ? false : (val && typeof val === 'string' ? val : '__nuxt'),
    },
    rootTag: {
      $resolve: val => val && typeof val === 'string' ? val : 'div',
    },
    rootAttrs: {
      $resolve: async (val, get) => {
        const rootId = await get('app.rootId')
        return defu(typeof val === 'object' ? val as Record<string, any> : undefined, { id: rootId === false ? undefined : (rootId || '__nuxt') })
      },
    },
    teleportTag: {
      $resolve: val => val && typeof val === 'string' ? val : 'div',
    },
    teleportId: {
      $resolve: val => val === false ? false : (val && typeof val === 'string' ? val : 'teleports'),
    },
    teleportAttrs: {
      $resolve: async (val, get) => {
        const teleportId = await get('app.teleportId')
        return defu(typeof val === 'object' ? val as Record<string, any> : undefined, { id: teleportId === false ? undefined : (teleportId || 'teleports') })
      },
    },
    spaLoaderTag: {
      $resolve: val => val && typeof val === 'string' ? val : 'div',
    },
    spaLoaderAttrs: {
      id: '__nuxt-loader',
    },
  },
  spaLoadingTemplate: {
    $resolve: async (val, get) => {
      if (typeof val === 'string') {
        return resolve(await get('srcDir'), val)
      }
      if (typeof val === 'boolean') {
        return val
      }
      return null
    },
  },
  plugins: [],
  css: {
    $resolve: (val) => {
      if (!Array.isArray(val)) {
        return []
      }
      const css: string[] = []
      for (const item of val) {
        if (typeof item === 'string') {
          css.push(item)
        }
      }
      return css
    },
  },
  unhead: {
    legacy: {
      $resolve: async (val, get) => {
        if (typeof val !== 'boolean') { return false }
        if ((await get('future.compatibilityVersion') as number) >= 5) {
          if (val) {
            schemaDiagnostics.NUXT_B5013()
          }
          return false
        }
        return val
      },
    },
    vite: {},
    renderSSRHeadOptions: {
      $resolve: (val: unknown) => ({
        omitLineBreaks: true,
        ...typeof val === 'object' ? val : {},
      }),
    },
  },
})
