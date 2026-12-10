import type { NitroApp } from 'nitropack/types'
import { checkAppConfig } from 'nuxt/internal/runtime-config'

import appConfig from '#internal/nuxt/app-config'
import schema, { reported } from '#internal/nuxt/app-config-schema'

export default (_nitroApp: NitroApp): void => {
  checkAppConfig(appConfig, schema, reported)
}
