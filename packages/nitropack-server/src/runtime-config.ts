import { readFileSync } from 'node:fs'
import type { Nuxt } from '@nuxt/schema'
import { getBuildTimeRuntimeConfigPaths, getBuildTimeRuntimeConfigValues, getRuntimeConfigSchema } from '@nuxt/kit/internal'
import type { Nitro } from 'nitropack/types'

import { nitroBuildDiagnostics } from './diagnostics.ts'

export const RUNTIME_CONFIG_SCHEMA_ID = '#internal/nuxt/runtime-config-schema'
export const RUNTIME_CONFIG_CONSTANTS_ID = '#internal/nuxt/runtime-config-constants'
export const NITROPACK_CONFIG_IMPORT = '#internal/nuxt/nitropack-config'
export const APP_CONFIG_SCHEMA_ID = '#internal/nuxt/app-config-schema'

const NITRO_CONFIG_MODULE_RE = /[\\/]nitropack(?:-nightly)?[\\/]dist[\\/]runtime[\\/]internal[\\/]config\.mjs$/
const USE_RUNTIME_CONFIG_EXPORT_RE = /\bexport\s+function\s+useRuntimeConfig\b/

/**
 * Whether the server applies environment variables through a runtime config schema: when a
 * schema is declared, or with `compatibilityVersion: 5`, where every value is typed by its
 * default. Otherwise nitro's own `useRuntimeConfig` is left as it is.
 */
export function usesRuntimeConfigSchema (nuxt: Nuxt): boolean {
  return inferRuntimeConfigSchema(nuxt) || !!nuxt.options._runtimeConfigSchemas?.length
}

function inferRuntimeConfigSchema (nuxt: Nuxt): boolean {
  return (nuxt.options.future?.compatibilityVersion ?? 4) >= 5
}

/**
 * The schema the server applies environment variables to the runtime config with. Before
 * `compatibilityVersion: 5`, `strictPaths` lists the schemas declared in `nuxt.config`:
 * only their issues stop the server, while issues with schemas from modules only warn.
 */
export function getRuntimeConfigSchemaModule (nuxt: Nuxt, nitro: Nitro): string {
  const infer = inferRuntimeConfigSchema(nuxt)
  const schema = getRuntimeConfigSchema(nitro.options.runtimeConfig as Record<string, unknown>, nuxt.options._runtimeConfigSchemas, { infer })
  const strictPaths = infer ? undefined : (nuxt.options._runtimeConfigSchemas ?? []).filter(entry => !entry.module).map(entry => entry.path.join('.'))
  return [
    `export default ${JSON.stringify(schema)}`,
    `export const strictPaths = ${JSON.stringify(strictPaths) ?? 'undefined'}`,
    `export * from '${RUNTIME_CONFIG_CONSTANTS_ID}'`,
  ].join('\n')
}

/**
 * The schema the app config is checked against in development, and the invalid values that were
 * reported when the schemas were declared.
 */
export function getAppConfigSchemaModule (nuxt: Nuxt): string {
  const schema = getRuntimeConfigSchema(nuxt.options.appConfig, nuxt.options._appConfigSchemas, { infer: false })
  const reported: Record<string, unknown> = {}
  for (const entry of nuxt.options._appConfigSchemas ?? []) {
    for (const path in entry.invalid) {
      if (isSerialisable(entry.invalid[path])) {
        reported[path] = entry.invalid[path]
      }
    }
  }
  return `export default ${JSON.stringify(schema)}\nexport const reported = ${JSON.stringify(reported)}`
}

/**
 * The values the build fixed, and the paths whose environment variables cannot replace them.
 * Every app carries this: `paths.ts` reads the build assets directory and the build id from it,
 * and an app without a schema pins them with the thin wrapper below.
 */
export function getRuntimeConfigConstantsModule (nuxt: Nuxt): string {
  return [
    `export const skipEnvPaths = ${JSON.stringify(getBuildTimeRuntimeConfigPaths(nuxt))}`,
    `export const buildTimeValues = ${JSON.stringify(getBuildTimeRuntimeConfigValues(nuxt))}`,
  ].join('\n')
}

/**
 * Replace nitro's runtime config module with a wrapper that keeps the values the build fixed,
 * for an app that declares no schema. The wrapper imports nitro's own module through
 * `#internal/nuxt/nitropack-config`, which resolves to the same file under a query so the
 * transform below does not match it again.
 */
export function thinRuntimeConfigPlugin (wrapperPath: string) {
  let configId: string | undefined
  const marker = '?nuxt-original'
  return {
    name: 'nuxt:runtime-config-thin',
    resolveId (id: string) {
      if (id === NITROPACK_CONFIG_IMPORT && configId) {
        return configId + marker
      }
    },
    load (id: string) {
      if (id.endsWith(marker)) {
        return readFileSync(id.slice(0, -marker.length), 'utf8')
      }
    },
    transform: {
      filter: { id: NITRO_CONFIG_MODULE_RE },
      handler (code: string, id: string) {
        if (!USE_RUNTIME_CONFIG_EXPORT_RE.test(code)) {
          return
        }
        configId = id
        const specifier = JSON.stringify(wrapperPath)
        return { code: `export * from ${specifier}`, map: null }
      },
    },
  }
}

function isSerialisable (value: unknown): boolean {
  try {
    return JSON.stringify(value) !== undefined
  } catch {
    return false
  }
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
