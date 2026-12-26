import type { NuxtOptions } from '@nuxt/schema'
import type { NitroConfig } from 'nitropack/types'
import { resolveAppBaseURL } from '@nuxt/kit/internal'
import { normalize } from 'pathe'

/**
 * Normalise every string `handler` path Nitro receives to forward slashes. `file://` URLs are
 * left as they are, because `pathe` collapses their slashes.
 */
export function normalizeNitroHandlerPaths (handlers: NitroConfig['handlers']): void {
  for (const handler of handlers || []) {
    if (typeof handler?.handler === 'string' && !handler.handler.startsWith('file://')) {
      handler.handler = normalize(handler.handler)
    }
  }
}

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
  }
}

/** The tracing channels Nitro receives: `tracingChannel`, with `nitro.tracingChannel` merged on top. */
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
