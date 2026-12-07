import type { Nuxt } from '@nuxt/schema'
import { isNuxtMajorVersion } from '@nuxt/kit'
import { getBuildTimeRuntimeConfigPaths, getBuildTimeRuntimeConfigValues, getRuntimeConfigSchema } from '@nuxt/kit/internal'
import { normalize } from 'pathe'
import type { Nitro } from 'nitro/types'

import { nitroBuildDiagnostics } from './diagnostics.ts'

export const RUNTIME_CONFIG_SCHEMA_ID = '#internal/nuxt/runtime-config-schema'
export const APP_CONFIG_SCHEMA_ID = '#internal/nuxt/app-config-schema'
const NITRO_RUNTIME_CONFIG_ID = '#nitro/virtual/runtime-config'

const USE_RUNTIME_CONFIG_EXPORT_RE = /\bexport\s*\{[^}]*\buseRuntimeConfig\b[^}]*\}|\bexport\s+(?:async\s+)?(?:function\*?|const|let|var)\s+useRuntimeConfig\b/

/**
 * The schema the server applies environment variables to the runtime config with. On Nuxt 4
 * before `compatibilityVersion: 5`, `strictPaths` lists the schemas declared in `nuxt.config`:
 * only their issues stop the server, while issues with schemas from modules only warn.
 */
export function getRuntimeConfigSchemaModule (nuxt: Nuxt, nitro: Nitro): string {
  const schema = getRuntimeConfigSchema(nitro.options.runtimeConfig as Record<string, unknown>, nuxt.options._runtimeConfigSchemas)
  const strictPaths = isNuxtMajorVersion(4, nuxt) && (nuxt.options.future?.compatibilityVersion ?? 4) < 5
    ? (nuxt.options._runtimeConfigSchemas ?? []).filter(entry => !entry.module).map(entry => entry.path.join('.'))
    : undefined
  return `export default ${JSON.stringify(schema)}\nexport const strictPaths = ${JSON.stringify(strictPaths) ?? 'undefined'}\nexport const skipEnvPaths = ${JSON.stringify(getBuildTimeRuntimeConfigPaths(nuxt))}\nexport const buildTimeValues = ${JSON.stringify(getBuildTimeRuntimeConfigValues(nuxt))}`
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

function isSerialisable (value: unknown): boolean {
  try {
    return JSON.stringify(value) !== undefined
  } catch {
    return false
  }
}

/**
 * Replace every module that implements `useRuntimeConfig` on nitro's serialised runtime config
 * with a re-export of `runtimeConfigPath`, so that environment variables are applied once,
 * and every reader of the runtime config receives the same values.
 *
 * With `strict`, the build fails if no module was replaced.
 */
export function runtimeConfigPlugin (runtimeConfigPath: string, { strict = false } = {}) {
  const ownPath = normalize(runtimeConfigPath)
  const isOwnModule = (id: string) => normalize(id).startsWith(ownPath)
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
    resolveId: {
      filter: { id: /^#nitro\/virtual\/runtime-config$/ },
      async handler (this: PluginContext, id: string, importer: string | undefined, options: Record<string, unknown>) {
        if (!importer || !isOwnModule(importer)) {
          return
        }
        const resolved = await this.resolve(id, importer, { ...options, skipSelf: true })
        if (!resolved) {
          throw nitroBuildDiagnostics.NUXT_B9012({ id }, { method: 'error' })
        }
        return resolved
      },
    },
    transform: {
      filter: { code: NITRO_RUNTIME_CONFIG_ID },
      handler (code: string, id: string) {
        if (isOwnModule(id) || id.includes(NITRO_RUNTIME_CONFIG_ID) || !USE_RUNTIME_CONFIG_EXPORT_RE.test(code)) {
          return
        }
        replaced = true
        return { code: `export { useRuntimeConfig } from ${JSON.stringify(runtimeConfigPath)}`, map: null }
      },
    },
  }
}

interface PluginContext {
  resolve: (id: string, importer?: string, options?: Record<string, unknown>) => Promise<{ id: string } | null>
}
