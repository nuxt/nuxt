import type { NuxtOptions } from '@nuxt/schema'
import type { NitroConfig } from 'nitro/types'
import { resolveAppBaseURL } from '@nuxt/kit/internal'

/**
 * The runtime config Nitro receives: a relative `app.baseURL` is resolved against the root. A
 * runtime config that needs no change is returned as it is.
 */
export function resolveNitroRuntimeConfig (runtimeConfig: NitroConfig['runtimeConfig']): NitroConfig['runtimeConfig'] {
  const app = runtimeConfig?.app as { baseURL?: unknown } | undefined
  const configuredBaseURL = typeof app?.baseURL === 'string' ? app.baseURL : undefined
  const baseURL = configuredBaseURL === undefined ? undefined : resolveAppBaseURL(configuredBaseURL)
  if (!runtimeConfig || baseURL === configuredBaseURL) {
    return runtimeConfig
  }
  return {
    ...runtimeConfig,
    app: { ...app, baseURL },
  } as NitroConfig['runtimeConfig']
}

/** The tracing channels Nitro forwards: `tracingChannel`, with `nitro.tracingChannel` merged on top. */
export function resolveNitroTracingChannel (options: Pick<NuxtOptions, 'tracingChannel' | 'nitro'>): NitroConfig['tracingChannel'] {
  const value = (options.nitro as NitroConfig).tracingChannel
  if (value === false) {
    return false
  }
  const override = value && typeof value === 'object' ? value : undefined
  if (!options.tracingChannel && !override) {
    return value === true ? {} : false
  }
  return { ...options.tracingChannel || {}, ...override }
}
