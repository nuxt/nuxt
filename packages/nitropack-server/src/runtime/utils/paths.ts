import { joinRelativeURL } from 'ufo'
import { useRuntimeConfig } from 'nitropack/runtime'

export function baseURL (): string {
  // TODO: support passing event to `useRuntimeConfig`
  return useRuntimeConfig().app.baseURL
}

/**
 * The build assets directory and the build id are fixed when the app is built, so they are read
 * once rather than per request, and the generated `paths.mjs` the v3 builder uses exports them
 * the same way.
 *
 * Reading them needs a runtime config, which a unit test that imports this module directly does
 * not set up, so a missing config leaves them empty rather than failing the import.
 */
function buildConstants (): { buildAssetsDir?: string, buildId?: string } {
  try {
    return useRuntimeConfig()?.app ?? {}
  } catch {
    return {}
  }
}

const constants = /* @__PURE__ */ buildConstants()
export const buildAssetsDir: string = constants.buildAssetsDir ?? ''
export const buildId: string = constants.buildId ?? ''

export function buildAssetsURL (...path: string[]): string {
  return joinRelativeURL(publicAssetsURL(), buildAssetsDir, ...path)
}

export function publicAssetsURL (...path: string[]): string {
  // TODO: support passing event to `useRuntimeConfig`
  const app = useRuntimeConfig().app
  const publicBase = app.cdnURL as string || app.baseURL
  return path.length ? joinRelativeURL(publicBase, ...path) : publicBase
}
