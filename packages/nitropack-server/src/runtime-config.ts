import type { Nuxt } from '@nuxt/schema'
import { getBuildTimeRuntimeConfigPaths, getBuildTimeRuntimeConfigValues, getRuntimeConfigSchema } from '@nuxt/kit/internal'
import type { Nitro } from 'nitropack/types'

import { nitroBuildDiagnostics } from './diagnostics.ts'

export const RUNTIME_CONFIG_SCHEMA_ID = '#internal/nuxt/runtime-config-schema'

const NITRO_CONFIG_MODULE_RE = /[\\/]nitropack(?:-nightly)?[\\/]dist[\\/]runtime[\\/]internal[\\/]config\.mjs$/
const USE_RUNTIME_CONFIG_EXPORT_RE = /\bexport\s+function\s+useRuntimeConfig\b/

/** The schema the server applies environment variables to the runtime config with. */
export function getRuntimeConfigSchemaModule (nuxt: Nuxt, nitro: Nitro): string {
  const schema = getRuntimeConfigSchema(nitro.options.runtimeConfig as Record<string, unknown>, nuxt.options._runtimeConfigSchemas)
  return `export default ${JSON.stringify(schema)}\nexport const skipEnvPaths = ${JSON.stringify(getBuildTimeRuntimeConfigPaths(nuxt))}\nexport const buildTimeValues = ${JSON.stringify(getBuildTimeRuntimeConfigValues(nuxt))}`
}

/**
 * Replace nitro's runtime config module with a re-export of `runtimeConfigPath`, so that
 * environment variables are applied through the runtime config schema.
 *
 * With `strict`, the build fails if nitro's module was not replaced.
 */
export function runtimeConfigPlugin (runtimeConfigPath: string, { strict = false } = {}) {
  let replaced = false
  return {
    name: 'nuxt:runtime-config',
    buildStart () {
      replaced = false
    },
    buildEnd (error?: Error) {
      if (strict && !error && !replaced) {
        throw nitroBuildDiagnostics.NUXT_B9012({ id: 'useRuntimeConfig' }, { method: 'error' })
      }
    },
    transform: {
      filter: { id: NITRO_CONFIG_MODULE_RE },
      handler (code: string) {
        if (!USE_RUNTIME_CONFIG_EXPORT_RE.test(code)) {
          return
        }
        replaced = true
        const specifier = JSON.stringify(runtimeConfigPath)
        return { code: `export * from ${specifier}\nexport { default } from ${specifier}`, map: null }
      },
    },
  }
}
