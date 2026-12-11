import { klona } from 'klona'
import destr from 'destr'
import { snakeCase } from 'scule'
import type { RuntimeConfigSchemaNode, RuntimeConfigSchemaObject } from '@nuxt/schema/internal'
import { applyRuntimeConfigSchema } from 'nuxt/internal/runtime-config/schema'
import { canonicalValue, checkRuntimeConfigIssues, describeIgnoredEnv, describeMismatch, ignoredEnvFix, mismatchFix, partitionRuntimeConfigIssues, runtimeConfigDiagnostics, warnRuntimeConfigIssues } from 'nuxt/internal/runtime-config'
import type { IgnoredRuntimeConfigEnv, RuntimeConfigValueMismatch } from 'nuxt/internal/runtime-config'

export interface RuntimeConfigEnvOptions {
  prefix: string
  altPrefix: string
  envExpansion: boolean
  /** Values whose environment variables are ignored at runtime because the build sets them. */
  skip?: readonly string[]
  /** The values the build gave the paths in `skip`, which `onSkip` reports against. */
  buildTimeValues?: Record<string, string>
  /** Called with each environment variable that `skip` makes the server ignore. */
  onSkip?: (ignored: IgnoredRuntimeConfigEnv) => void
}

/** The environment options nitro applies to its serialised runtime config. */
export function getRuntimeConfigEnvOptions (config: Record<string, any>, env: Record<string, string | undefined>): RuntimeConfigEnvOptions {
  return {
    prefix: 'NITRO_',
    altPrefix: config.nitro?.envPrefix ?? env.NITRO_ENV_PREFIX ?? '_',
    envExpansion: Boolean(config.nitro?.envExpansion ?? env.NITRO_ENV_EXPANSION ?? false),
  }
}

/**
 * Create a function that applies environment variables to a copy of `config`. Values that
 * `schema` describes are coerced and validated; the rest are cast with `destr`, as nitro does.
 *
 * Invalid values throw, as do missing required values except while prerendering, when
 * reading a missing value throws instead. With `strictPaths`, only values at or below one
 * of those paths throw; the rest warn once and keep their default.
 */
export function createRuntimeConfigResolver<T extends Record<string, any>> (config: T, schema: RuntimeConfigSchemaObject, env: Record<string, string | undefined>, strictPaths?: string[], skipEnvPaths?: string[], buildTimeValues?: Record<string, string>): () => T {
  const options: RuntimeConfigEnvOptions = {
    ...getRuntimeConfigEnvOptions(config, env),
    skip: skipEnvPaths,
    buildTimeValues,
  }
  let error: Error | undefined
  let warned = false
  return () => {
    if (error) {
      throw error
    }
    const resolved = klona(config)
    const ignored: IgnoredRuntimeConfigEnv[] = []
    options.onSkip = (skipped) => {
      if (!ignored.some(entry => entry.path === skipped.path)) {
        ignored.push(skipped)
      }
    }
    const { fatal, lenient } = partitionRuntimeConfigIssues(applyRuntimeConfigSchema(resolved, schema, { env, ...options }), strictPaths)
    applyEnv(resolved, options, env, schema)
    if (!warned) {
      warned = true
      if (skipEnvPaths?.length) {
        reportSkippedFromEnv(resolved, options, env, skipEnvPaths, buildTimeValues, ignored)
      }
      for (const skipped of ignored) {
        reportIgnoredEnv(skipped)
      }
      for (const [path, buildValue] of Object.entries(buildTimeValues ?? {})) {
        const value = path.split('.').reduce<unknown>((target, key) => (target as Record<string, unknown> | undefined)?.[key], resolved)
        const received = value == null ? '' : String(value)
        if (canonicalValue(path, received) !== canonicalValue(path, buildValue)) {
          reportMismatch({ path, value: received, buildValue })
        }
      }
      warnRuntimeConfigIssues(lenient)
    }
    try {
      return checkRuntimeConfigIssues(resolved, schema, fatal)
    } catch (cause) {
      throw error = cause as Error
    }
  }
}

/**
 * Report the environment variables `skip` ignores. A schema only describes some of them, so the
 * list is walked rather than the schema: an app with no schema still has values the build sets.
 */
function reportSkippedFromEnv (config: Record<string, any>, options: RuntimeConfigEnvOptions, env: Record<string, string | undefined>, skip: readonly string[], buildTimeValues: Record<string, string> | undefined, ignored: IgnoredRuntimeConfigEnv[]): void {
  for (const path of skip) {
    const envKey = snakeCase(path.replace(/\./g, '_')).toUpperCase()
    const prefixed = env[options.prefix + envKey]
    let envValue = prefixed ?? env[options.altPrefix + envKey]
    let name = prefixed === undefined ? options.altPrefix + envKey : options.prefix + envKey
    if (envValue === undefined) {
      // an object variable for an ancestor of this path, as nitro accepts it
      const ancestor = path.split('.')[0]!
      const ancestorKey = snakeCase(ancestor).toUpperCase()
      const ancestorValue = env[options.prefix + ancestorKey] ?? env[options.altPrefix + ancestorKey]
      const parsed = ancestorValue === undefined ? undefined : destr(ancestorValue)
      const nested = isObject(parsed) ? path.split('.').slice(1).reduce<unknown>((target, key) => (isObject(target) ? target[key] : undefined), parsed) : undefined
      if (nested === undefined) {
        continue
      }
      envValue = typeof nested === 'string' ? nested : JSON.stringify(nested)
      name = (env[options.prefix + ancestorKey] === undefined ? options.altPrefix : options.prefix) + ancestorKey
    }
    if (envValue === undefined) {
      continue
    }
    const current = buildTimeValues?.[path] ?? String(path.split('.').reduce<unknown>((target, key) => (target as Record<string, unknown> | undefined)?.[key], config) ?? '')
    if (canonicalValue(path, current) === canonicalValue(path, envValue)) {
      continue
    }
    if (!ignored.some(entry => entry.path === path)) {
      ignored.push({ path, env: name, value: envValue, buildValue: current })
    }
  }
}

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

/** Drop the values `skip` lists from an object an environment variable supplies. */
function withoutSkipped (value: Record<string, any>, options: RuntimeConfigEnvOptions, parentPath: string): Record<string, any> {
  if (!options.skip?.length) {
    return value
  }
  const copy: Record<string, any> = {}
  for (const key in value) {
    const path = parentPath ? `${parentPath}.${key}` : key
    if (options.skip.includes(path)) {
      continue
    }
    copy[key] = isObject(value[key]) ? withoutSkipped(value[key], options, path) : value[key]
  }
  return copy
}

/** Apply environment variables as nitro does, skipping the values that `node` describes. */
function applyEnv (obj: Record<string, any>, options: RuntimeConfigEnvOptions, env: Record<string, string | undefined>, node?: RuntimeConfigSchemaNode, parentKey = '', parentPath = ''): void {
  for (const key in obj) {
    const child = isObjectNode(node) ? node.p[key] : undefined
    if (child && !isObjectNode(child)) {
      continue
    }
    const subKey = parentKey ? `${parentKey}_${key}` : key
    const path = parentPath ? `${parentPath}.${key}` : key
    // the build gave this value, so an environment variable cannot change it at runtime
    if (options.skip?.includes(path)) {
      continue
    }
    const envKey = snakeCase(subKey).toUpperCase()
    const envValue = destr(env[options.prefix + envKey] ?? env[options.altPrefix + envKey])
    if (isObjectNode(child)) {
      if (isObject(obj[key])) {
        if (isObject(envValue)) {
          obj[key] = { ...obj[key], ...Object.fromEntries(Object.entries(envValue ?? {}).filter(([name]) => !Object.hasOwn(child.p, name))) }
        }
        applyEnv(obj[key], options, env, child, subKey, path)
      }
      continue
    }
    if (isObject(obj[key])) {
      if (isObject(envValue)) {
        obj[key] = { ...obj[key], ...withoutSkipped(envValue, options, path) }
        applyEnv(obj[key], options, env, undefined, subKey, path)
      } else if (envValue === undefined) {
        applyEnv(obj[key], options, env, undefined, subKey, path)
      } else {
        obj[key] = envValue ?? obj[key]
      }
    } else {
      obj[key] = envValue ?? obj[key]
    }
    if (options.envExpansion && typeof obj[key] === 'string') {
      obj[key] = (obj[key] as string).replace(ENV_EXPANSION_RE, (match: string, name: string) => env[name] || match)
    }
  }
}

const ENV_EXPANSION_RE = /\{\{([^{}]*)\}\}/g

function isObject (value: unknown): value is Record<string, any> {
  return typeof value === 'object' && !Array.isArray(value)
}

function isObjectNode (node: RuntimeConfigSchemaNode | undefined): node is RuntimeConfigSchemaObject {
  return typeof node === 'object' && 'p' in node
}
