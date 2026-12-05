import type { RuntimeConfigSchemaObject } from '@nuxt/schema/internal'
import { applyRuntimeConfigSchema, formatRuntimeConfigIssues } from './schema'
import type { IgnoredRuntimeConfigEnv } from './schema'
import { runtimeConfigDiagnostics } from './diagnostics'
import { guardMissingRuntimeConfig } from './prerender'

/**
 * Create a `useRuntimeConfig` for a server builder from its serialised runtime config. The
 * first call applies environment variables to `config` in place, according to `schema`.
 *
 * `strictPaths` is unused: every path this schema describes is validated. `skipEnvPaths` lists
 * the values whose environment variables are ignored, because the build sets them.
 *
 * Invalid values throw. Missing required values throw too, except while prerendering, when
 * reading a missing value throws instead.
 */
export function createRuntimeConfig<T extends Record<string, any>> (config: T, schema: RuntimeConfigSchemaObject, strictPaths?: string[], skipEnvPaths?: string[]): () => T {
  let applied = false
  let error: Error | undefined
  return () => {
    if (error) {
      throw error
    }
    if (applied) {
      return config
    }
    const env = globalThis.process?.env ?? {}
    const ignored: IgnoredRuntimeConfigEnv[] = []
    const issues = applyRuntimeConfigSchema(config, schema, {
      env,
      prefix: 'NITRO_',
      altPrefix: config.nitro?.envPrefix ?? env.NITRO_ENV_PREFIX ?? 'NUXT_',
      envExpansion: Boolean(config.nitro?.envExpansion ?? env.NITRO_ENV_EXPANSION ?? false),
      skip: skipEnvPaths,
      onSkip: skipped => ignored.push(skipped),
    })
    applied = true
    for (const skipped of ignored) {
      runtimeConfigDiagnostics.NUXT_E8021(skipped)
    }
    if (issues.length) {
      if (import.meta.prerender && !issues.some(issue => 'received' in issue)) {
        return config = guardMissingRuntimeConfig(config, schema, issues)
      }
      const formatted = formatRuntimeConfigIssues(issues)
      if (import.meta.dev || import.meta.prerender) {
        throw error = runtimeConfigDiagnostics.NUXT_E8014({ issues: formatted })
      } else {
        throw error = new Error(`[NUXT_E8014] The runtime config does not match its schema:\n  - ${formatted}\n\nSee https://nuxt.com/docs/5.x/errors/e8014`)
      }
    }
    return config
  }
}
