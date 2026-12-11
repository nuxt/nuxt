import type { RuntimeConfigSchemaObject } from '@nuxt/schema/internal'
import { applyRuntimeConfigSchema, canonicalValue, formatRuntimeConfigIssues } from './schema'
import type { IgnoredRuntimeConfigEnv, RuntimeConfigIssue } from './schema'
import { runtimeConfigDiagnostics } from './diagnostics'
import { describeIgnoredEnv, describeMismatch, ignoredEnvFix, mismatchFix } from './messages'
import type { RuntimeConfigValueMismatch } from './messages'
import { guardMissingRuntimeConfig } from './prerender'

export { checkAppConfig } from './app-config'
export { canonicalValue } from './schema'
export type { IgnoredRuntimeConfigEnv } from './schema'
export { runtimeConfigDiagnostics } from './diagnostics'
export { describeIgnoredEnv, describeMismatch, ignoredEnvFix, mismatchFix } from './messages'
export type { RuntimeConfigValueMismatch } from './messages'

/**
 * The diagnostics library is only bundled when a warning can be reported in development or while
 * prerendering. A production server prints the same text itself.
 */
function reportIgnoredEnv (ignored: IgnoredRuntimeConfigEnv): void {
  if (import.meta.dev || import.meta.prerender) {
    runtimeConfigDiagnostics.NUXT_E8021(ignored)
    return
  }
  console.warn(`[NUXT_E8021] ${describeIgnoredEnv(ignored)}\n  fix: ${ignoredEnvFix}`)
}

function reportMismatch (mismatch: RuntimeConfigValueMismatch): void {
  if (import.meta.dev || import.meta.prerender) {
    runtimeConfigDiagnostics.NUXT_E8022(mismatch)
    return
  }
  console.warn(`[NUXT_E8022] ${describeMismatch(mismatch)}\n  fix: ${mismatchFix}`)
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
    const { fatal, lenient } = partitionRuntimeConfigIssues(applyRuntimeConfigSchema(config, schema, {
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
    }), strictPaths)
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
    warnRuntimeConfigIssues(lenient)
    try {
      return config = checkRuntimeConfigIssues(config, schema, fatal)
    } catch (cause) {
      throw error = cause as Error
    }
  }
}

/**
 * Split `issues` into those that stop the server and those that only warn. Without
 * `strictPaths`, every issue stops the server; otherwise only the issues of values at or
 * below one of `strictPaths` do.
 */
export function partitionRuntimeConfigIssues (issues: RuntimeConfigIssue[], strictPaths?: string[]): { fatal: RuntimeConfigIssue[], lenient: RuntimeConfigIssue[] } {
  if (!strictPaths) {
    return { fatal: issues, lenient: [] }
  }
  const fatal: RuntimeConfigIssue[] = []
  const lenient: RuntimeConfigIssue[] = []
  for (const issue of issues) {
    const isStrict = strictPaths.some(path => !path || issue.path === path || issue.path.startsWith(`${path}.`))
    ;(isStrict ? fatal : lenient).push(issue)
  }
  return { fatal, lenient }
}

/** Report issues that do not stop the server. */
export function warnRuntimeConfigIssues (issues: RuntimeConfigIssue[]): void {
  if (!issues.length) {
    return
  }
  const formatted = formatRuntimeConfigIssues(issues)
  if (import.meta.dev || import.meta.prerender) {
    runtimeConfigDiagnostics.NUXT_E8014({ issues: formatted }, { method: 'warn' })
  } else {
    console.warn(`[NUXT_E8014] The runtime config does not match its schema:\n  - ${formatted}\n\nSee https://nuxt.com/docs/4.x/errors/e8014`)
  }
}

/**
 * Throw for issues that stop the server. While prerendering, missing values only throw
 * when they are read, so `config` is returned guarded.
 */
export function checkRuntimeConfigIssues<T extends Record<string, any>> (config: T, schema: RuntimeConfigSchemaObject, issues: RuntimeConfigIssue[]): T {
  if (!issues.length) {
    return config
  }
  if (import.meta.prerender && !issues.some(issue => 'received' in issue)) {
    return guardMissingRuntimeConfig(config, schema, issues)
  }
  const formatted = formatRuntimeConfigIssues(issues)
  if (import.meta.dev || import.meta.prerender) {
    throw runtimeConfigDiagnostics.NUXT_E8014({ issues: formatted })
  }
  throw new Error(`[NUXT_E8014] The runtime config does not match its schema:\n  - ${formatted}\n\nSee https://nuxt.com/docs/4.x/errors/e8014`)
}
