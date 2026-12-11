import { joinRelativeURL } from 'ufo'
import { useRuntimeConfig } from 'nitropack/runtime'

import { buildTimeValues } from '#internal/nuxt/runtime-config-constants'

export function baseURL (): string {
  // TODO: support passing event to `useRuntimeConfig`
  return useRuntimeConfig().app.baseURL
}

/** The build assets directory and the build id, as the app was built. */
export const buildAssetsDir: string = buildTimeValues['app.buildAssetsDir'] ?? ''
export const buildId: string = buildTimeValues['app.buildId'] ?? ''

export function buildAssetsURL (...path: string[]): string {
  return joinRelativeURL(publicAssetsURL(), buildAssetsDir, ...path)
}

export function publicAssetsURL (...path: string[]): string {
  // TODO: support passing event to `useRuntimeConfig`
  const app = useRuntimeConfig().app
  const publicBase = app.cdnURL as string || app.baseURL
  return path.length ? joinRelativeURL(publicBase, ...path) : publicBase
}
