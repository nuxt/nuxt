import { isAbsolute } from 'pathe'
import { resolveModulePath } from 'exsolve'
import type { Nuxt } from '@nuxt/schema'

import { resolveAlias } from '../resolve.ts'
import { directoryToURL } from './esm.ts'

/** The parts of a Vite module node the dev CSS collection reads. */
export interface DevCssModuleNode {
  file?: string | null
  importers?: Set<{ id: string | null }>
}

/** The parts of a Vite environment module graph the dev CSS collection reads. */
export interface DevCssModuleGraph {
  urlToModuleMap: Map<string, DevCssModuleNode>
}

/** Matches a module id that points at a stylesheet, with or without a query. */
export const IS_CSS_RE = /\.(?:css|scss|sass|postcss|pcss|less|stylus|styl)(?:\?[^.]+)?$/

function hasRawQuery (id: string): boolean {
  const index = id.indexOf('?')
  return index !== -1 && new URLSearchParams(id.slice(index + 1)).has('raw')
}

/**
 * Convert an absolute file path to the dev-server URL Vite serves it from.
 *
 * Windows paths start with a drive letter rather than a slash, so the separator
 * has to be added rather than assumed.
 */
export function toFsUrl (path: string): string {
  return '/@fs' + path.replace(/^(?!\/)/, '/')
}

/** Vite serves non-path ids, such as `\0` virtual modules, from `/@id/`. */
function toDevUrl (url: string): string {
  if (url[0] === '/' || url[0] === '.') { return url }
  if (isAbsolute(url)) { return toFsUrl(url) }
  return '/@id/' + url.replace('\0', '__x00__')
}

/**
 * Resolve the global CSS entries from `nuxt.options.css` to `/@fs/...`
 * dev-server URLs, paired with the absolute path they resolved to.
 */
export function resolveGlobalCss (nuxt: Nuxt): Array<{ file: string, url: string }> {
  const out = new Map<string, string>()
  for (const entry of nuxt.options.css) {
    if (typeof entry !== 'string') { continue }
    const resolved = resolveAlias(entry, nuxt.options.alias)
    if (isAbsolute(resolved)) {
      out.set(resolved, toFsUrl(resolved))
      continue
    }
    const fromModules = resolveModulePath(resolved, {
      try: true,
      from: nuxt.options.modulesDir.map(d => directoryToURL(d)),
    })
    if (fromModules) {
      out.set(fromModules, toFsUrl(fromModules))
    }
  }
  return Array.from(out, ([file, url]) => ({ file, url }))
}

/**
 * Union of the CSS the ssr module graph has loaded and the globally-registered
 * CSS, with global entries the graph already covers dropped: the graph url and
 * the `/@fs/...` url for the same file are different strings that would
 * otherwise both be emitted as `<link>` tags.
 */
export function collectDevCss (nuxt: Nuxt, moduleGraph: DevCssModuleGraph): string[] {
  const urls = new Set<string>()
  const files = new Set<string>()
  const seen = new Set<DevCssModuleNode>()
  for (const [url, node] of moduleGraph.urlToModuleMap.entries()) {
    if (!IS_CSS_RE.test(url) || hasRawQuery(url)) { continue }
    const importers = node.importers
    if (!importers?.size || [...importers].every(i => i.id && hasRawQuery(i.id))) { continue }
    if (seen.has(node)) { continue }
    seen.add(node)
    urls.add(toDevUrl(url))
    if (node.file) { files.add(node.file) }
  }

  for (const entry of resolveGlobalCss(nuxt)) {
    if (!files.has(entry.file)) { urls.add(entry.url) }
  }

  return [...urls]
}
