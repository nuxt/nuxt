import { existsSync, readFileSync } from 'node:fs'
import ignore from 'ignore'
import { isAbsolute, join, relative, resolve } from 'pathe'
import { tryUseNuxt } from './context.ts'
import { getLayerDirectories } from './layers.ts'
import type { Nuxt } from '@nuxt/schema'

export function createIsIgnored (nuxt: Nuxt | null | undefined = tryUseNuxt()): (pathname: string, stats?: unknown) => boolean {
  return (pathname, stats) => isIgnored(pathname, stats, nuxt)
}

// cache of layer root paths sorted by descending length per Nuxt instance.
const layerRootsCache = new WeakMap<Nuxt, string[]>()

/**
 * Return a filter function to filter an array of paths
 */
export function isIgnored (pathname: string, _stats?: unknown, nuxt: Nuxt | null | undefined = tryUseNuxt()): boolean {
  // Happens with CLI reloads
  if (!nuxt) {
    return false
  }

  if (!nuxt._ignore) {
    nuxt._ignore = ignore(nuxt.options.ignoreOptions)
    nuxt._ignore.add(resolveNuxtIgnorePatterns(nuxt))
  }

  return matchesIgnore(nuxt, nuxt._ignore, pathname)
}

/** Whether `matcher` ignores `pathname`, relative to the layer root it is in. */
export function matchesIgnore (nuxt: Nuxt, matcher: NonNullable<Nuxt['_ignore']>, pathname: string): boolean {
  let cwds = layerRootsCache.get(nuxt)
  if (!cwds) {
    cwds = getLayerDirectories(nuxt)
      .map(dirs => dirs.root)
      .sort((a, b) => b.length - a.length)
    layerRootsCache.set(nuxt, cwds)
  }
  // layer roots are stored with a trailing slash, so when `pathname`
  // is below a layer root the relative path is exactly the suffix after
  // that prefix
  for (const cwdWithSlash of cwds) {
    if (pathname.startsWith(cwdWithSlash)) {
      const relativePath = pathname.slice(cwdWithSlash.length)
      return !!(relativePath && matcher.ignores(relativePath))
    }
  }
  const relativePath = relative(nuxt.options.rootDir, pathname)
  if (relativePath[0] === '.' && relativePath[1] === '.') {
    return false
  }
  return !!(relativePath && matcher.ignores(relativePath))
}

const NEGATION_RE = /^(!?)(.*)$/
const LEADING_SLASH_RE = /^\/+/

export function readNuxtIgnorePatterns (nuxt: Nuxt): string[] {
  const nuxtignoreFile = join(nuxt.options.rootDir, '.nuxtignore')
  if (existsSync(nuxtignoreFile)) {
    const contents = readFileSync(nuxtignoreFile, 'utf-8')
    return contents.trim().split(/\r?\n/)
  }
  return []
}

export function resolveNuxtIgnorePatterns (nuxt: Nuxt, relativePath?: string): string[] {
  const ignorePatterns = (nuxt.options.ignore ?? []).flatMap(s => resolveGroupSyntax(s))
  ignorePatterns.push(...readNuxtIgnorePatterns(nuxt))

  if (relativePath) {
    const relToRoot = relative(nuxt.options.rootDir, relativePath)
    const isInsideRoot = relToRoot !== '..' && !relToRoot.startsWith('../') && !isAbsolute(relToRoot)
    // Map ignore patterns based on if they start with * or !*
    return ignorePatterns.map((p) => {
      const [_, negation = '', pattern] = p.match(NEGATION_RE) || []
      if (pattern && pattern[0] === '*') {
        return p
      }
      const target = (pattern || p).replace(LEADING_SLASH_RE, '')
      if (isInsideRoot && (target === '**' || target.startsWith('**/'))) {
        return negation + target
      }
      return negation + relative(relativePath, resolve(nuxt.options.rootDir, target))
    })
  }

  return ignorePatterns
}

export function resolveIgnorePatterns (relativePath?: string): string[] {
  const nuxt = tryUseNuxt()

  // Happens with CLI reloads
  if (!nuxt) {
    return []
  }

  return resolveNuxtIgnorePatterns(nuxt, relativePath)
}

/**
 * This function turns string containing groups '**\/*.{spec,test}.{js,ts}' into an array of strings.
 * For example will '**\/*.{spec,test}.{js,ts}' be resolved to:
 * ['**\/*.spec.js', '**\/*.spec.ts', '**\/*.test.js', '**\/*.test.ts']
 * @param group string containing the group syntax
 * @returns {string[]} array of strings without the group syntax
 */
export function resolveGroupSyntax (group: string): string[] {
  let groups = [group]
  while (groups.some(group => group.includes('{'))) {
    groups = groups.flatMap((group) => {
      const [head, ...tail] = group.split('{')
      if (tail.length) {
        const [body = '', ...rest] = tail.join('{').split('}')
        return body.split(',').map(part => `${head}${part}${rest.join('')}`)
      }

      return group
    })
  }
  return groups
}
