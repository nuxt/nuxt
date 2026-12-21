import { createHash } from 'node:crypto'
import { existsSync } from 'node:fs'
import { readFile } from 'node:fs/promises'
import { basename, dirname, isAbsolute, join, normalize, relative } from 'pathe'
import type { Nuxt } from '@nuxt/schema'

import { isInsideNodeModules, isWithinDir } from './paths.ts'

const LOCKFILES = ['package-lock.json', 'npm-shrinkwrap.json', 'yarn.lock', 'pnpm-lock.yaml', 'pnpm-workspace.yaml', 'bun.lock', 'bun.lockb', 'deno.lock']

/**
 * Directory holding persistent build caches, inside the closest `node_modules` of the workspace.
 *
 * @internal
 */
export function getBuildCacheDir (nuxt: Nuxt): string {
  const workspaceDir = normalize(nuxt.options.workspaceDir)
  let cacheDir = join(workspaceDir, 'node_modules')
  if (!existsSync(cacheDir)) {
    const rootDir = nuxt.options.rootDir ? normalize(nuxt.options.rootDir) : undefined
    let ancestorMatch: string | undefined
    let projectMatch: string | undefined

    for (const dir of nuxt.options.modulesDir || []) {
      if (!dir) { continue }
      const normalized = normalize(dir).replace(/\/+$/, '')
      if (basename(normalized) !== 'node_modules') {
        continue
      }
      const parent = dirname(normalized)
      if (isInsideNodeModules(parent)) {
        continue
      }
      if (isWithinDir(workspaceDir, parent)) {
        if ((!ancestorMatch || normalized.length > ancestorMatch.length) && existsSync(normalized)) {
          ancestorMatch = normalized
        }
      } else if (rootDir && isWithinDir(parent, workspaceDir) && isWithinDir(rootDir, parent)) {
        if ((!projectMatch || normalized.length < projectMatch.length) && existsSync(normalized)) {
          projectMatch = normalized
        }
      }
    }

    cacheDir = ancestorMatch || projectMatch || cacheDir
  }
  return join(cacheDir, '.cache/nuxt/builds')
}

/**
 * Whether production builds read and write the build cache.
 *
 * @internal
 */
export function isBuildCacheEnabled (nuxt: Nuxt): boolean {
  const analyze = nuxt.options.build?.analyze
  const analyzing = typeof analyze === 'object' ? !!analyze?.enabled : !!analyze
  return !nuxt.options._prepare && !nuxt.options.dev && !!nuxt.options.experimental?.buildCache && !analyzing
}

/**
 * Record files that an environment's build read, so that the build cache only reuses its output
 * while they are unchanged.
 *
 * @internal
 */
export function addBuildInputs (nuxt: Nuxt, environment: string, files: Iterable<string>): void {
  nuxt._buildInputs ??= new Map()
  let inputs = nuxt._buildInputs.get(environment)
  if (!inputs) {
    inputs = new Set()
    nuxt._buildInputs.set(environment, inputs)
  }
  for (const id of files) {
    const file = id.replace(QUERY_RE, '')
    if (isAbsolute(file)) {
      inputs.add(file)
    }
  }
}

const QUERY_RE = /\?.*$/

/**
 * Hash a value deterministically, with object keys sorted and functions compared by their source.
 * `buildDir` is replaced in every string, as it moves into `node_modules/.cache` once `.nuxt` exists.
 *
 * @internal
 */
export function hashBuildValue (value: unknown, buildDir?: string): string {
  const serialized = stableStringify(value, new WeakSet())
  return createHash('sha256').update(buildDir ? serialized.replaceAll(buildDir, '<buildDir>') : serialized).digest('base64url')
}

function stableStringify (value: unknown, seen: WeakSet<object>): string {
  if (typeof value === 'function') {
    return JSON.stringify(`[function ${value.toString()}]`)
  }
  if (typeof value === 'bigint' || typeof value === 'symbol') {
    return JSON.stringify(value.toString())
  }
  if (value === undefined) {
    return 'null'
  }
  if (value === null || typeof value !== 'object') {
    return JSON.stringify(value)
  }
  if (value instanceof Date) {
    return JSON.stringify(Number.isNaN(value.getTime()) ? 'Invalid Date' : value.toISOString())
  }
  if (value instanceof RegExp || value instanceof URL) {
    return JSON.stringify(value.toString())
  }
  if (seen.has(value)) {
    return '"[circular]"'
  }
  seen.add(value)
  let out: string
  if (Array.isArray(value)) {
    out = '[' + value.map(item => stableStringify(item, seen)).join(',') + ']'
  } else if (value instanceof Map || value instanceof Set) {
    out = stableStringify([...value], seen)
  } else {
    out = '{' + Object.keys(value).sort().map(key => `${JSON.stringify(key)}:${stableStringify((value as Record<string, unknown>)[key], seen)}`).join(',') + '}'
  }
  seen.delete(value)
  return out
}

const dependencyHashes = new WeakMap<Nuxt, Promise<string>>()

/**
 * Hash of the lockfiles of the workspace, the project and its local layers, which pins every
 * installed dependency.
 *
 * @internal
 */
export function getDependencyHash (nuxt: Nuxt): Promise<string> {
  let cached = dependencyHashes.get(nuxt)
  if (!cached) {
    cached = hashDependencyFiles(nuxt)
    dependencyHashes.set(nuxt, cached)
  }
  return cached
}

async function hashDependencyFiles (nuxt: Nuxt): Promise<string> {
  const dirs = new Set([nuxt.options.workspaceDir, nuxt.options.rootDir])
  for (const layer of nuxt.options._layers) {
    if (!isInsideNodeModules(layer.cwd)) {
      dirs.add(layer.config.rootDir || layer.cwd)
    }
  }
  const hash = createHash('sha256')
  for (const dir of dirs) {
    for (const name of LOCKFILES) {
      const contents = await readFile(join(dir, name)).catch(() => undefined)
      if (contents) {
        hash.update(`${relative(nuxt.options.workspaceDir, dir)}/${name}\0`).update(contents).update('\0')
      }
    }
  }
  return hash.digest('base64url')
}
