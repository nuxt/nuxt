import process from 'node:process'
import { snakeCase } from 'scule'
import destr from 'destr'
import { klona } from 'klona'
import type { H3Event } from 'h3'
import type { NitroRuntimeConfig } from 'nitropack/types'

import { buildTimeValues, skipEnvPaths } from '#internal/nuxt/runtime-config-constants'
import { useRuntimeConfig as useNitroRuntimeConfig } from '#internal/nuxt/nitropack-config'
import { describeIgnoredEnv, describeMismatch, ignoredEnvFix, mismatchFix } from 'nuxt/internal/runtime-config/messages'

export * from '#internal/nuxt/nitropack-config'

/** The prefixes nitro reads a value's environment variable from, most specific first. */
function envPrefixes (config: Record<string, any>): string[] {
  const altPrefix = (config.nitro as { envPrefix?: string } | undefined)?.envPrefix ?? process.env.NITRO_ENV_PREFIX ?? '_'
  return ['NITRO_', altPrefix]
}

/** The environment variable nitro reads `key` from, spelled the way nitro spells it. */
function envName (key: string, config: Record<string, any>): string | undefined {
  const suffix = snakeCase(key).toUpperCase()
  for (const prefix of envPrefixes(config)) {
    const name = prefix + suffix
    if (process.env[name] !== undefined) {
      return name
    }
  }
}

function isObject (value: unknown): value is Record<string, any> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

/**
 * The environment variable that supplied `path`, and the value it holds. Nitro merges an object
 * variable at any level, so every ancestor of the path is checked before the key itself.
 */
function fromEnv (path: string, config: Record<string, any>): { name: string, value: string } | undefined {
  const segments = path.split('.')
  for (let depth = segments.length; depth >= 1; depth--) {
    const name = envName(segments.slice(0, depth).join('_'), config)
    if (!name) {
      continue
    }
    let value: unknown = destr(process.env[name])
    for (const segment of segments.slice(depth)) {
      if (!isObject(value)) {
        value = undefined
        break
      }
      value = value[segment]
    }
    if (value !== undefined) {
      return { name, value: typeof value === 'string' ? value : JSON.stringify(value) }
    }
  }
}

const reportedEnv = new Set<string>()
const reportedMismatch = new Set<string>()

function reportIgnored (config: Record<string, any>): void {
  for (const path of skipEnvPaths) {
    if (reportedEnv.has(path)) {
      continue
    }
    const found = fromEnv(path, config)
    const buildValue = buildTimeValues[path] ?? ''
    if (!found || found.value === buildValue) {
      continue
    }
    reportedEnv.add(path)
    console.warn(`[NUXT_E8021] ${describeIgnoredEnv({ path, env: found.name, value: found.value, buildValue })}\n  fix: ${ignoredEnvFix}`)
  }
}

function reportMismatch (path: string, value: unknown): void {
  if (reportedMismatch.has(path)) {
    return
  }
  reportedMismatch.add(path)
  console.warn(`[NUXT_E8022] ${describeMismatch({ path, value: String(value), buildValue: buildTimeValues[path]! })}\n  fix: ${mismatchFix}`)
}

const pinnedCopies = new WeakMap<object, NitroRuntimeConfig>()

/**
 * Put the values the build fixed back on `config`, which nitro has already applied env to. The
 * shared config is frozen, so it is copied and the copy cached. A per-event config is a fresh
 * copy of its own, so it is pinned in place.
 */
function pin (config: NitroRuntimeConfig): NitroRuntimeConfig {
  const source = Object.isFrozen(config) ? (pinnedCopies.get(config) ?? klona(config)) : config
  if (Object.isFrozen(config)) {
    pinnedCopies.set(config, source)
  }
  reportIgnored(source)
  for (const path of skipEnvPaths) {
    const segments = path.split('.')
    const key = segments.pop()!
    const parents: Record<string, any>[] = []
    let target = source as Record<string, any>
    for (const segment of segments) {
      if (!isObject(target[segment])) {
        target[segment] = {}
      }
      target = target[segment]
      parents.push(target)
    }
    const received = target[key]
    if (received === buildTimeValues[path]) {
      continue
    }
    if (fromEnv(path, source)) {
      target[key] = buildTimeValues[path]
    } else if (received !== undefined) {
      // the runtime config declares this value itself, so it stays and is reported instead
      reportMismatch(path, received)
    } else if (path in buildTimeValues) {
      target[key] = buildTimeValues[path]
    }
  }
  return source
}

/** Nuxt's `useRuntimeConfig`, keeping the values the build fixed. */
export function useRuntimeConfig (event?: H3Event): NitroRuntimeConfig {
  return pin(useNitroRuntimeConfig(event))
}

/** Nitro's own default export, which reads the config through the property access. */
export default new Proxy(Object.create(null), {
  get: (_, prop: string) => (prop in useRuntimeConfig() ? useRuntimeConfig()[prop as keyof NitroRuntimeConfig] : undefined),
})
