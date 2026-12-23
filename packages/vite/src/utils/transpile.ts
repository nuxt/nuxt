import { useNuxt } from '@nuxt/kit'
import escapeRegExp from 'escape-string-regexp'
import { isAbsolute, normalize } from 'pathe'
import { withoutTrailingSlash } from 'ufo'

interface Envs {
  isDev: boolean
  isClient?: boolean
  isServer?: boolean
}

function resolveTranspile (envs: Envs): Array<string | RegExp> {
  const patterns: Array<string | RegExp> = []
  for (const entry of useNuxt().options.build.transpile) {
    const pattern = typeof entry === 'function' ? entry(envs) || undefined : entry
    if (typeof pattern === 'string') {
      patterns.push(normalize(pattern))
    } else if (pattern instanceof RegExp) {
      patterns.push(pattern)
    }
  }
  return patterns
}

export function getTranspilePatterns (envs: Envs): RegExp[] {
  return resolveTranspile(envs).map(pattern => typeof pattern === 'string' ? toTranspilePattern(pattern) : pattern)
}

/**
 * An absolute directory, like the root of a local or linked module, matches its own
 * files but not the dependencies installed beneath it.
 */
function toTranspilePattern (pattern: string): RegExp {
  if (!isAbsolute(pattern)) {
    return new RegExp(escapeRegExp(pattern))
  }
  const filePrefix = pattern.startsWith('/') ? '(?:file:\\/\\/)?' : '(?:file:\\/\\/\\/)?'
  if (pattern === '/') {
    return new RegExp(`^${filePrefix}(?=[\\\\/])(?![^?#]*[\\\\/]node_modules[\\\\/])`)
  }
  const dir = escapeRegExp(withoutTrailingSlash(pattern)).replace(/\//g, '[\\\\/]')
  return new RegExp(`^${filePrefix}${dir}(?=[\\\\/?#]|$)(?![^?#]*[\\\\/]node_modules[\\\\/])`)
}

/** The string patterns of `build.transpile`, for `optimizeDeps.exclude`. */
export function getTranspileStrings (envs: Envs): string[] {
  return resolveTranspile(envs).filter(pattern => typeof pattern === 'string')
}
