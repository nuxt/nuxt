import type { Nuxt } from '@nuxt/schema'
import { getBuildTimeRuntimeConfigPaths, getBuildTimeRuntimeConfigValues, getRuntimeConfigSchema, resolveServerRuntimeConfig } from '@nuxt/kit/internal'
import type { Nitro, NitroConfig } from 'nitropack/types'
import type { Plugin } from 'rollup'

import { nitroBuildDiagnostics } from './diagnostics.ts'
import { resolveNitroRuntimeConfig } from './options.ts'

export const RUNTIME_CONFIG_SCHEMA_ID = '#internal/nuxt/runtime-config-schema'

const NITRO_CONFIG_MODULE_RE = /[\\/]nitropack(?:-nightly)?[\\/]dist[\\/]runtime[\\/]internal[\\/]config\.mjs$/
const USE_RUNTIME_CONFIG_EXPORT_RE = /\bexport\s+function\s+useRuntimeConfig\b/
const NITRO_INTERNAL_MODULE_RE = /[\\/]nitropack(?:-nightly)?[\\/]dist[\\/]runtime[\\/]internal[\\/]/
const NITRO_PRESET_RUNTIME_RE = /[\\/]nitropack(?:-nightly)?[\\/]dist[\\/]presets[\\/](?:.+[\\/])?runtime[\\/]/
const RELATIVE_CONFIG_MODULE_RE = /^\.\.?\/config\.mjs$/

/** The runtime config and schema the server applies environment variables with. */
export function getRuntimeConfigSchemaModule (nuxt: Nuxt, nitro: Nitro): string {
  const runtimeConfig = resolveServerRuntimeConfig(
    resolveNitroRuntimeConfig(nuxt.options.runtimeConfig as NitroConfig['runtimeConfig']) as Record<string, unknown> | undefined,
    nitro.options.runtimeConfig as Record<string, unknown> | undefined,
  )
  const schema = getRuntimeConfigSchema(runtimeConfig, nuxt.options._runtimeConfigSchemas)
  return `export default ${JSON.stringify(schema)}\nexport const runtimeConfig = ${JSON.stringify(runtimeConfig)}\nexport const skipEnvPaths = ${JSON.stringify(getBuildTimeRuntimeConfigPaths(nuxt))}\nexport const buildTimeValues = ${JSON.stringify(getBuildTimeRuntimeConfigValues(nuxt))}`
}

interface RuntimeConfigPluginOptions {
  strict?: boolean
  served?: { runtimeConfig: string, nitroRuntime: string }
}

/**
 * Replace nitro's runtime config module with a re-export of `runtimeConfigPath`, so that
 * environment variables are applied through the runtime config schema.
 *
 * With `served`, nitro's internal and preset modules import `served.runtimeConfig` and
 * `served.nitroRuntime` instead, so that they read the base URL the server is mounted on.
 *
 * With `strict`, the build fails if nitro's module was not replaced.
 */
export function runtimeConfigPlugin (runtimeConfigPath: string, { strict = false, served }: RuntimeConfigPluginOptions = {}): Plugin {
  let replaced = false
  return {
    name: 'nuxt:runtime-config',
    resolveId: {
      order: 'pre',
      handler (id, importer, options) {
        if (!served || !importer) {
          return
        }
        if (RELATIVE_CONFIG_MODULE_RE.test(id) && NITRO_INTERNAL_MODULE_RE.test(importer)) {
          return this.resolve(served.runtimeConfig, importer, { ...options, skipSelf: true })
        }
        if (id === 'nitropack/runtime' && NITRO_PRESET_RUNTIME_RE.test(importer)) {
          return this.resolve(served.nitroRuntime, importer, { ...options, skipSelf: true })
        }
      },
    },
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
