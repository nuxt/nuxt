import { definePlugin } from 'nitro'
import appConfig from '#internal/nuxt/app-config'
import schema, { buildTimeConfig } from '#internal/nuxt/app-config-schema'
import { checkAppConfig } from '#internal/nuxt/host'

export default definePlugin(() => {
  checkAppConfig(appConfig, schema, buildTimeConfig)
})
