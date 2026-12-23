import { buildTimeValues } from '#internal/nuxt/runtime-config-schema'

/** The base URL the server is mounted on: the built `app.baseURL`, or the runtime config value with `experimental.runtimeBaseURL`. */
export function getServedBaseURL (runtimeConfig: { app: { baseURL: string } }): string {
  return buildTimeValues['app.baseURL'] ?? runtimeConfig.app.baseURL
}
