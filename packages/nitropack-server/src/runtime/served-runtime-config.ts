import type { H3Event } from 'h3'
import type { NitroRuntimeConfig } from 'nitropack/types'

import { useRuntimeConfig as useResolvedRuntimeConfig } from './runtime-config'
import { getServedBaseURL } from './utils/base-url'

const servedConfigs = new WeakMap<NitroRuntimeConfig, NitroRuntimeConfig>()

/** The runtime config with `app.baseURL` set to the base URL the server is mounted on. */
export function useRuntimeConfig (event?: H3Event): NitroRuntimeConfig {
  const config = useResolvedRuntimeConfig(event)
  const baseURL = getServedBaseURL(config)
  if (config.app.baseURL === baseURL) {
    return config
  }
  let served = servedConfigs.get(config)
  if (!served) {
    served = { ...config, app: { ...config.app, baseURL } }
    servedConfigs.set(config, served)
  }
  return served
}
