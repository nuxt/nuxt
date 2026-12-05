import type { NitroLegacyOptions, NuxtOptions } from '@nuxt/schema'
import { defu } from 'defu'

import { optionsDiagnostics } from '../diagnostics.ts'
import { assign, isObject, isPlainObject, objectOrEmpty } from '../validate.ts'
import type { RawConfig } from '../validate.ts'
import { withFallbackValues } from './app.ts'

type NitroKeys =
  | 'routeRules' | 'prerender' | 'nitroLegacy' | 'serverHandlers' | 'devServerHandlers'
  | '_serverPlugins' | '_rendererPlugins' | 'tracingChannel' | 'nitro' | 'runtimeConfig'

export type NitroOptions = Pick<NuxtOptions, NitroKeys>

type Resolved = Pick<NuxtOptions, 'runtimeConfig' | '_nitroMajor' | 'server'> & { compatibilityVersion: number, nitroAutoImports: boolean }

const NITRO_BUILDER = '@nuxt/nitro-server'

export function resolveNitro (input: RawConfig, resolved: Resolved): NitroOptions {
  const routeRules = input.routeRules === undefined ? {} : input.routeRules
  const prerender = input.prerender === undefined ? {} : input.prerender
  const nitro = objectOrEmpty(input.nitro)
  const runtimeConfig = isPlainObject(nitro.runtimeConfig) && Object.keys(nitro.runtimeConfig).length > 0
    ? defu(withFallbackValues(nitro.runtimeConfig), resolved.runtimeConfig) as NuxtOptions['runtimeConfig']
    : resolved.runtimeConfig
  const nitroPrerender = resolveNitroPrerender(prerender, nitro.prerender)

  return {
    routeRules,
    prerender,
    nitroLegacy: resolveNitroLegacy(input.nitroLegacy, resolved),
    serverHandlers: input.serverHandlers === undefined ? [] : input.serverHandlers,
    devServerHandlers: input.devServerHandlers === undefined ? [] : input.devServerHandlers,
    _serverPlugins: input._serverPlugins === undefined ? [] : input._serverPlugins,
    _rendererPlugins: input._rendererPlugins === undefined ? [] : input._rendererPlugins,
    tracingChannel: resolveTracingChannel(input.tracingChannel),
    runtimeConfig,
    nitro: assign(input.nitro, {
      runtimeConfig,
      routeRules: {
        ...routeRules,
        ...(nitro.routeRules && typeof nitro.routeRules === 'object' ? nitro.routeRules : {}),
      },
      prerender: withGenerateRoutes(nitroPrerender, input, resolved),
    }),
  }
}

/**
 * A key set in `nitro.prerender` replaces the same top-level key, apart from `routes` and
 * `ignore`, which are combined when both are arrays.
 */
function resolveNitroPrerender (prerender: unknown, override: unknown): RawConfig {
  const topLevel = objectOrEmpty(prerender)
  const nitroPrerender = objectOrEmpty(override)
  const resolved: RawConfig = { ...prerender as RawConfig, ...nitroPrerender }
  for (const key of ['routes', 'ignore'] as const) {
    if (Array.isArray(topLevel[key]) && Array.isArray(nitroPrerender[key])) {
      resolved[key] = [...new Set([...topLevel[key], ...nitroPrerender[key]])]
      optionsDiagnostics.NUXT_B5042({ option: `prerender.${key}` })
    }
  }
  return resolved
}

/**
 * The Nitro v3 builder no longer adds `generate.routes` to the routes it prerenders, while 4.x
 * still supports the option. Give them to the builder that would otherwise drop them; the
 * nitropack builder reads `generate.routes` itself.
 */
function withGenerateRoutes (prerender: RawConfig, input: RawConfig, resolved: Resolved): RawConfig {
  const builder = resolved.server?.builder
  if (builder !== NITRO_BUILDER || resolved._nitroMajor !== 3) {
    return prerender
  }
  const routes = objectOrEmpty(input.generate).routes
  if (!Array.isArray(routes) || !routes.length) {
    return prerender
  }
  const existing = Array.isArray(prerender.routes) ? prerender.routes : []
  return { ...prerender, routes: [...new Set([...existing, ...routes])] }
}

function resolveNitroLegacy (value: unknown, resolved: Resolved): NitroOptions['nitroLegacy'] {
  const input = value === true || isObject(value) ? value : defaultNitroLegacy(value, resolved)
  const enabled = input !== false
  const toggles: NitroLegacyOptions = objectOrEmpty(input)
  return {
    imports: toggles.imports ?? enabled,
    h3: toggles.h3 ?? enabled,
    specifiers: toggles.specifiers ?? enabled,
    runtimeConfig: toggles.runtimeConfig ?? enabled,
    config: toggles.config ?? enabled,
  }
}

function defaultNitroLegacy (value: unknown, resolved: Resolved): boolean | NitroLegacyOptions {
  if (value === false || resolved._nitroMajor !== 3 || resolved.compatibilityVersion >= 5) {
    return false
  }
  return resolved.nitroAutoImports === false ? { imports: false } : true
}

function resolveTracingChannel (value: unknown): NuxtOptions['tracingChannel'] {
  if (value === true) {
    return { nuxt: true, srvx: true, h3: true, unstorage: true }
  }
  if (isObject(value)) {
    return { nuxt: true, srvx: true, h3: true, unstorage: true, ...value }
  }
  return false
}
