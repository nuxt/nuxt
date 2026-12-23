import { readFileSync } from 'node:fs'
import { isAbsolute } from 'pathe'
import { resolveModulePath } from 'exsolve'
import escapeRE from 'escape-string-regexp'

import { nitroImplicitDependencies } from './utils.ts'

/** Nitro subpaths that only exist for the builder, and should never be bundled into the server. */
const BUILDER_ONLY_NITRO_EXPORTS = new Set(['./builder', './vite', './vite/types', './types', './tsconfig', './package.json'])

const NITRO_SPECIFIER_RE = /^nitro(?:\/|$)/
const NITRO_IMPLICIT_DEPENDENCY_RE = new RegExp(`^(?:${nitroImplicitDependencies.map(escapeRE).join('|')})(?:/|$)`)

/**
 * `nitro` and its subpaths, mapped to the copy `@nuxt/nitro-server` resolved.
 *
 * Used as a last resort by the resolution plugins, never as an alias: nitro is a dependency
 * of this package rather than of the user's project, so a bare `nitro/cache` import from
 * module code has no resolution base that can reach it, while nitro's own runtime must keep
 * resolving through nitro, or the dev server and the app end up with separate instances of
 * modules that hold state (the route rules among them).
 */
export function getNitroPackageResolutions (): Record<string, string> {
  const aliases: Record<string, string> = {}
  const manifest = resolveModulePath('nitro/package.json', { from: import.meta.url, try: true })
  if (!manifest) {
    return aliases
  }

  let exports: Record<string, unknown>
  try {
    exports = (JSON.parse(readFileSync(manifest, 'utf8')) as { exports?: Record<string, unknown> }).exports || {}
  } catch {
    return aliases
  }

  for (const key in exports) {
    if (key.includes('*') || BUILDER_ONLY_NITRO_EXPORTS.has(key)) {
      continue
    }
    // a conditional entry is left to the bundler, which resolves it for its own target
    if (typeof exports[key] !== 'string') {
      continue
    }
    const specifier = key === '.' ? 'nitro' : `nitro/${key.slice(2)}`
    const resolved = resolveModulePath(specifier, { from: import.meta.url, try: true })
    if (resolved) {
      aliases[specifier] = resolved
    }
  }

  return aliases
}

/** Resolve `nitro` and its subpaths for a virtual importer, which has no location to resolve from. */
export function createNitroVirtualImporterResolvePlugin (nitroResolutions: Record<string, string>) {
  return {
    name: 'nuxt:nitro-resolve-virtual',
    resolveId: {
      order: 'pre' as const,
      filter: { id: NITRO_SPECIFIER_RE },
      handler (source: string, importer?: string) {
        if (importer && !isAbsolute(importer)) {
          return nitroResolutions[source]
        }
      },
    },
  }
}

/**
 * Resolve {@link nitroImplicitDependencies} for importers that cannot reach them.
 *
 * Ordered last, so it answers only what nitro's own resolution declined, and answers
 * unconditionally: rolldown calls `resolveId` more than once per specifier, so a hook that
 * probes with `this.resolve` before answering sees its own earlier answer and declines.
 */
export function createNitroFallbackResolvePlugin (nitroResolutions: Record<string, string>, conditions: () => string[] | undefined) {
  const resolutions = new Map<string, string | undefined>(Object.entries(nitroResolutions))
  const from = [resolveModulePath('nitro/package.json', { from: import.meta.url, try: true }) ?? import.meta.url, import.meta.url]

  return {
    name: 'nuxt:nitro-resolve-fallback',
    resolveId: {
      order: 'post' as const,
      filter: { id: NITRO_IMPLICIT_DEPENDENCY_RE },
      handler (source: string) {
        if (!resolutions.has(source)) {
          resolutions.set(source, NITRO_SPECIFIER_RE.test(source) ? undefined : resolveModulePath(source, { from, conditions: conditions(), try: true }))
        }
        return resolutions.get(source)
      },
    },
  }
}
