import type { NuxtOptions, ResolvedNitroLegacyOptions } from '@nuxt/schema'

import { optionsDiagnostics } from '../diagnostics.ts'
import { bool, isObject, objectOrEmpty, warnInvalid } from '../validate.ts'
import type { RawConfig } from '../validate.ts'
import { mergeRuntimeConfig } from './app.ts'

type NitroKeys =
  | 'routeRules' | 'prerender' | 'nitroLegacy' | 'serverHandlers' | 'devServerHandlers'
  | '_serverPlugins' | '_rendererPlugins' | '_serverTemplates' | 'tracingChannel' | 'nitro' | 'runtimeConfig'

export type NitroOptions = Pick<NuxtOptions, NitroKeys>

/**
 * `routeRules`, `prerender` and `runtimeConfig` are shared with the `nitro` namespace. A route set
 * in `nitro.routeRules` replaces the same top-level route, `nitro.runtimeConfig` is merged into
 * `runtimeConfig`, and a key set in `nitro.prerender` replaces the same top-level key, apart from
 * the two lists, which are combined.
 */
export function resolveNitro (input: RawConfig, resolved: Pick<NuxtOptions, 'runtimeConfig'>): NitroOptions {
  const nitro = objectOrEmpty(input.nitro)
  if (hasNitroEnvExpansion(nitro)) {
    optionsDiagnostics.NUXT_B5055()
  }
  const routeRules = { ...objectOrEmpty(input.routeRules), ...objectOrEmpty(nitro.routeRules) }
  const prerender = resolvePrerender(input.prerender, nitro.prerender)
  const runtimeConfig = isObject(nitro.runtimeConfig) && Object.keys(nitro.runtimeConfig).length > 0
    ? mergeRuntimeConfig(nitro.runtimeConfig, resolved.runtimeConfig)
    : resolved.runtimeConfig
  const { envPrefix } = objectOrEmpty(runtimeConfig.nitro)
  if (envPrefix !== undefined && envPrefix !== 'NUXT_') {
    optionsDiagnostics.NUXT_B5056({ prefix: String(envPrefix) })
  }

  return {
    routeRules,
    prerender,
    runtimeConfig,
    nitroLegacy: resolveNitroLegacy(input.nitroLegacy),
    serverHandlers: input.serverHandlers === undefined ? [] : input.serverHandlers,
    devServerHandlers: input.devServerHandlers === undefined ? [] : input.devServerHandlers,
    _serverPlugins: input._serverPlugins === undefined ? [] : input._serverPlugins,
    _rendererPlugins: input._rendererPlugins === undefined ? [] : input._rendererPlugins,
    _serverTemplates: input._serverTemplates === undefined ? {} : input._serverTemplates,
    tracingChannel: resolveTracingChannel(input.tracingChannel),
    nitro: {
      ...nitro,
      plugins: Array.isArray(nitro.plugins) ? nitro.plugins : [],
      handlers: Array.isArray(nitro.handlers) ? nitro.handlers : [],
      devHandlers: Array.isArray(nitro.devHandlers) ? nitro.devHandlers : [],
      // eslint-disable-next-line @typescript-eslint/no-deprecated
      routeRules,
      prerender,
      // eslint-disable-next-line @typescript-eslint/no-deprecated
      runtimeConfig,
    },
  } as NitroOptions
}

/**
 * The `prerender` options. A key set in `nitro.prerender` replaces the same top-level key, except
 * for the two lists, which are combined: both hold routes or matchers the user wants applied.
 */
function resolvePrerender (value: unknown, override: unknown): NuxtOptions['prerender'] {
  const prerender = objectOrEmpty(value)
  const nitroPrerender = objectOrEmpty(override)
  const resolved: RawConfig = { ...prerender, ...nitroPrerender }

  for (const [key, expected] of [['routes', 'an array of routes'], ['ignore', 'an array of patterns or matchers']] as const) {
    const topLevel = list(`prerender.${key}`, prerender[key], expected)
    const nitro = list(`nitro.prerender.${key}`, nitroPrerender[key], expected)
    if (!topLevel && !nitro) {
      // an invalid value was copied in by the spread
      delete resolved[key]
      continue
    }
    if (!topLevel || !nitro) {
      resolved[key] = topLevel ?? nitro
      continue
    }
    resolved[key] = [...new Set([...topLevel, ...nitro])]
    optionsDiagnostics.NUXT_B5042({ option: `prerender.${key}` })
  }

  return resolved as NuxtOptions['prerender']
}

function list (path: string, value: unknown, expected: string): unknown[] | undefined {
  if (value == null) {
    return
  }
  if (Array.isArray(value)) {
    return value
  }
  warnInvalid(path, value, expected)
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

function hasNitroEnvExpansion (nitro: RawConfig): boolean {
  if (isObject(nitro.experimental) && nitro.experimental.envExpansion !== undefined) {
    return true
  }
  for (const [key, value] of Object.entries(nitro)) {
    if (key.startsWith('$') && isObject(value) && isObject(value.experimental) && value.experimental.envExpansion !== undefined) {
      return true
    }
  }
  return false
}

function resolveNitroLegacy (value: unknown): ResolvedNitroLegacyOptions {
  const enabled = value === true || isObject(value)
  if (!enabled && value != null && value !== false) {
    warnInvalid('nitroLegacy', value, 'a boolean or an object')
  }
  const toggles = objectOrEmpty(value)
  return {
    imports: bool('nitroLegacy.imports', toggles.imports, enabled),
    h3: bool('nitroLegacy.h3', toggles.h3, enabled),
    specifiers: bool('nitroLegacy.specifiers', toggles.specifiers, enabled),
    runtimeConfig: bool('nitroLegacy.runtimeConfig', toggles.runtimeConfig, enabled),
    config: bool('nitroLegacy.config', toggles.config, enabled),
  }
}
