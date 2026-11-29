import type { NuxtOptions } from '@nuxt/schema'

import { assign, isObject, objectOrEmpty } from '../validate.ts'
import type { RawConfig } from '../validate.ts'

type NitroKeys =
  | 'routeRules' | 'prerender' | 'nitroLegacy' | 'serverHandlers' | 'devServerHandlers'
  | '_serverPlugins' | '_rendererPlugins' | 'tracingChannel' | 'nitro'

export type NitroOptions = Pick<NuxtOptions, NitroKeys>

type Resolved = Pick<NuxtOptions, 'runtimeConfig' | '_nitroMajor' | 'server'> & { compatibilityVersion: number, nitroAutoImports: boolean }

const NITRO_BUILDER = '@nuxt/nitro-server'

export function resolveNitro (input: RawConfig, resolved: Resolved): NitroOptions {
  const routeRules = input.routeRules === undefined ? {} : input.routeRules
  const prerender = input.prerender === undefined ? {} : input.prerender
  const tracingChannel = resolveTracingChannel(input.tracingChannel)
  const nitro = objectOrEmpty(input.nitro)
  const { runtimeConfig } = resolved
  const nitroPrerender = {
    ...prerender,
    ...(nitro.prerender && typeof nitro.prerender === 'object' ? nitro.prerender : {}),
  }

  return {
    routeRules,
    prerender,
    nitroLegacy: resolveNitroLegacy(input.nitroLegacy, resolved),
    serverHandlers: input.serverHandlers === undefined ? [] : input.serverHandlers,
    devServerHandlers: input.devServerHandlers === undefined ? [] : input.devServerHandlers,
    _serverPlugins: input._serverPlugins === undefined ? [] : input._serverPlugins,
    _rendererPlugins: input._rendererPlugins === undefined ? [] : input._rendererPlugins,
    tracingChannel,
    nitro: assign(input.nitro, {
      runtimeConfig: {
        ...runtimeConfig,
        app: {
          ...runtimeConfig.app,
          baseURL: runtimeConfig.app.baseURL.startsWith('./')
            ? runtimeConfig.app.baseURL.slice(1)
            : runtimeConfig.app.baseURL,
        },
        nitro: Object.assign({ envPrefix: 'NUXT_' }, runtimeConfig.nitro),
      },
      routeRules: {
        ...routeRules,
        ...(nitro.routeRules && typeof nitro.routeRules === 'object' ? nitro.routeRules : {}),
      },
      prerender: withGenerateRoutes(nitroPrerender, input, resolved),
      tracingChannel: resolveNitroTracingChannel(nitro.tracingChannel, tracingChannel),
    }),
  }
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
  if (value === true || isObject(value)) {
    return value as NitroOptions['nitroLegacy']
  }
  if (value === false || resolved._nitroMajor !== 3 || resolved.compatibilityVersion >= 5) {
    return false
  }
  return resolved.nitroAutoImports === false ? { imports: false } : true
}

function resolveTracingChannel (value: unknown): NuxtOptions['tracingChannel'] {
  if (value === true) {
    return { nuxt: true }
  }
  if (isObject(value)) {
    return { nuxt: true, ...value }
  }
  return false
}

function resolveNitroTracingChannel (value: unknown, topLevel: NuxtOptions['tracingChannel']) {
  if (value === false) {
    return false
  }
  const base = typeof topLevel === 'object' ? topLevel : null
  const override = isObject(value) ? value : null
  if (!base && !override) {
    return value === true ? {} : false
  }
  return { ...base, ...override }
}
