/**
 * The nitro v2 runtime surface, implemented on nitro v3.
 *
 * `nitropack`, `nitropack/runtime`, `nitropack/runtime/*` and `#internal/nitro`
 * resolve here for server code being run through the compat layer.
 */
import { useNitroApp as useNitroV3App } from 'nitro/app'
import type { NitroApp } from 'nitro/types'

import { toLegacyApp } from './legacy-plugin.ts'

/** The `nitroApp` that Nitro v2 plugins receive. */
export function useNitroApp (): NitroApp {
  return toLegacyApp(useNitroV3App())
}

export { getRouteRules } from '#nuxt-compat/route-rules'
export { defineErrorHandler as defineNitroErrorHandler, defineRouteMeta, definePlugin as defineNitroPlugin, definePlugin as nitroPlugin } from 'nitro'
export { useKV as useStorage } from 'nitro/kv'
export { defineTask, runTask } from 'nitro/task'
export { defineCachedHandler } from 'nitro/cache'
export { cachedEventHandler, cachedFunction, defineCachedEventHandler, defineCachedFunction } from './cache.ts'

export { useRuntimeConfig } from './runtime-config.ts'
export { defineRenderHandler } from './render.ts'
export { useEvent } from './event.ts'
export { useAppConfig } from '#nuxt-compat/app-config'

export * from './h3-v1.ts'
