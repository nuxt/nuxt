import type { RuntimeConfigSchemaObject } from '@nuxt/schema/internal'
import { applyRuntimeConfigSchema, canonicalValue, formatRuntimeConfigIssues } from './schema'
import type { IgnoredRuntimeConfigEnv } from './schema'
import { runtimeConfigDiagnostics } from './diagnostics'
import { describeIgnoredEnv, describeMismatch, fixIgnoredEnv, fixMismatch } from './messages'
import type { RuntimeConfigValueMismatch } from './messages'
import { guardMissingRuntimeConfig } from './prerender'

export { checkAppConfig } from './app-config'

/**
 * The diagnostics library is only bundled when a warning can be reported in development or while
 * prerendering. A production server prints the same text itself.
 */
function reportIgnoredEnv (ignored: IgnoredRuntimeConfigEnv): void {
  if (import.meta.dev || import.meta.prerender) {
    runtimeConfigDiagnostics.NUXT_E8021(ignored)
    return
  }
  console.warn(`[NUXT_E8021] ${describeIgnoredEnv(ignored)}\n  fix: ${fixIgnoredEnv(ignored.path)}`)
}

function reportMismatch (mismatch: RuntimeConfigValueMismatch): void {
  if (import.meta.dev || import.meta.prerender) {
    runtimeConfigDiagnostics.NUXT_E8022(mismatch)
    return
  }
  console.warn(`[NUXT_E8022] ${describeMismatch(mismatch)}\n  fix: ${fixMismatch(mismatch.path)}`)
}

/**
 * Create a `useRuntimeConfig` for a server builder from its serialised runtime config. The
 * first call applies environment variables to `config` in place, according to `schema`.
 *
 * `strictPaths` is unused: every path this schema describes is validated. `skipEnvPaths` lists
 * the values whose environment variables are ignored, and `buildTimeValues` holds the values the
 * build gave those paths, so a runtime config that carries something else is reported.
 *
 * Invalid values throw. Missing required values throw too, except while prerendering, when
 * reading a missing value throws instead.
 */
export function createRuntimeConfig<T extends Record<string, any>> (config: T, schema: RuntimeConfigSchemaObject, strictPaths?: string[], skipEnvPaths?: string[], buildTimeValues?: Record<string, string>): () => T {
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
      buildTimeValues,
      onSkip: (skipped) => {
        if (!ignored.some(entry => entry.path === skipped.path)) {
          ignored.push(skipped)
        }
      },
    })
    applied = true
    for (const skipped of ignored) {
      reportIgnoredEnv(skipped)
    }
    for (const [path, buildValue] of Object.entries(buildTimeValues ?? {})) {
      const value = path.split('.').reduce<unknown>((target, key) => (target as Record<string, unknown> | undefined)?.[key], config)
      const received = value == null ? '' : String(value)
      if (canonicalValue(path, received) !== canonicalValue(path, buildValue)) {
        reportMismatch({ path, value: received, buildValue })
      }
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
