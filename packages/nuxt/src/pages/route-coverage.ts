import type { NitroInstance, Nuxt, NuxtPage, RouteRuleConfig } from 'nuxt/schema'
import { relative } from 'pathe'
import { defu } from 'defu'
import { joinURL } from 'ufo'
import { vueRouterToRou3 } from 'unrouting'
import { getRouteRulesMatching, pageDiagnostics } from '@nuxt/kit/internal'
import type { RouteRulesMatching } from '@nuxt/kit/internal'
import { toArray } from '../utils.ts'

/**
 * Find the pages that `noScripts` or `ssr: false` route rules restrict to a single environment,
 * and record their source files in `nuxt.options._noScriptsPageSources` and
 * `nuxt.options._spaOnlyPageSources`.
 */
export function markPagesForRouteRules (nuxt: Nuxt, pages: NuxtPage[], nitro: NitroInstance | undefined) {
  const restrictedPages = new Map<NuxtPage, 'noScripts' | 'spaOnly'>()
  if (!nitro) { return restrictedPages }

  const matching = getRouteRulesMatching(nuxt)
  markPagesCoveredByRouteRule(pages, nitro, {
    matching,
    isCovered: rules => !!rules.noScripts,
    mark: (page, covered) => {
      if (covered) { restrictedPages.set(page, 'noScripts') }
    },
  })

  // server components render on the server by definition, whatever `ssr` says
  const conflicting: string[] = []
  markPagesCoveredByRouteRule(pages, nitro, {
    matching,
    isCovered: rules => rules.ssr === false,
    filter: page => page.mode !== 'server',
    mark: (page, covered, resolvedPath) => {
      if (!covered) { return }
      if (restrictedPages.get(page) === 'noScripts') {
        conflicting.push(resolvedPath)
        return
      }
      restrictedPages.set(page, 'spaOnly')
    },
  })

  if (conflicting.length) {
    pageDiagnostics.NUXT_B4021({ paths: conflicting.map(path => `\`${path}\``).join(', ') })
  }

  nuxt.options._noScriptsPageSources = [...restrictedPages]
    .filter(([page, stub]) => stub === 'noScripts' && page.file)
    .map(([page]) => relative(nuxt.options.srcDir, page.file!))
  // several routes can share a page file (`pages:extend`), so a file is only
  // client-only when none of the routes using it is server-rendered
  const getPageFiles = (page: NuxtPage) => [page.file, ...Object.values(page.components || {})]
    .filter((file): file is string => !!file)
  const ssrPageFiles = new Set<string>()
  const collectSSRPageFiles = (pages: NuxtPage[]) => {
    for (const page of pages) {
      if (restrictedPages.get(page) !== 'spaOnly') {
        for (const file of getPageFiles(page)) { ssrPageFiles.add(file) }
      }
      if (page.children?.length) { collectSSRPageFiles(page.children) }
    }
  }
  collectSSRPageFiles(pages)
  nuxt.options._spaOnlyPageSources = [...new Set([...restrictedPages]
    .filter(([, stub]) => stub === 'spaOnly')
    .flatMap(([page]) => getPageFiles(page))
    .filter(file => !ssrPageFiles.has(file))
    .map(file => relative(nuxt.options.srcDir, file)))]

  return restrictedPages
}

const UNESCAPE_RE = /\\(.)/g

/**
 * Derive a segment no literal rule can match, by extending a base until it collides with none of
 * the static segments in the rule set. Matching the probe then surfaces only the wildcard rules
 * that apply across a whole glob region.
 */
function createProbeSegment (routes: readonly { route: string }[]): string {
  const literals = new Set<string>()
  for (const { route } of routes) {
    for (const segment of route.split('/')) {
      literals.add(segment)
      literals.add(segment.replace(UNESCAPE_RE, '$1'))
    }
  }
  let probe = '__nuxt_route_rule_probe__'
  while (literals.has(probe)) { probe += '_' }
  return probe
}

const ROU3_MODIFIER_RE = /^[?+*]/

/** Length of the `(...)` group starting at `index`, or `0` if there is none. */
function groupLength (segment: string, index: number): number {
  if (segment[index] !== '(') { return 0 }
  let depth = 0
  for (let cursor = index; cursor < segment.length; cursor++) {
    const char = segment[cursor]
    if (char === '\\') { cursor++ } else if (char === '(') { depth++ } else if (char === ')' && --depth === 0) { return cursor + 1 - index }
  }
  return segment.length - index
}

/**
 * Turn one rou3 segment into the literal text it would match, substituting the probe for any
 * dynamic token. Escapes are honoured in both directions: `\:` is a literal `:` rather than a
 * param, and the backslash is dropped because rou3 matches against the unescaped path.
 */
function segmentToProbe (segment: string, probeSegment: string, paramRE: RegExp): { probe: string, dynamic: boolean, constrained: boolean } {
  let probe = ''
  let dynamic = false
  let constrained = false
  let index = 0
  while (index < segment.length) {
    const char = segment[index]!
    if (char === '\\') {
      probe += segment[index + 1] ?? ''
      index += 2
      continue
    }
    let length = 0
    if (char === '*') {
      length = segment.startsWith('**', index) ? 2 : 1
      length += paramRE.exec(segment.slice(index + length))?.[0].length ?? 0
    } else if (char === ':') {
      length = paramRE.exec(segment.slice(index))?.[0].length ?? 0
    } else if (char === '(') {
      length = groupLength(segment, index)
    }
    if (!length) {
      probe += char
      index++
      continue
    }
    dynamic = true
    probe += probeSegment
    const constraintLength = char === '(' ? 0 : groupLength(segment, index + length)
    if (constraintLength > 2 || (char === '(' && length > 2)) { constrained = true }
    index += length
    index += constraintLength
    index += ROU3_MODIFIER_RE.exec(segment.slice(index))?.[0].length ?? 0
  }
  return { probe, dynamic, constrained }
}

function patternToProbePath (pattern: string, probeSegment: string, paramRE: RegExp): string {
  return pattern.split('/').map(segment => segmentToProbe(segment, probeSegment, paramRE).probe).join('/')
}

const TRAILING_SLASH_RE = /\/$/

export interface RouteRuleCoverageOptions {
  matching: RouteRulesMatching
  isCovered: (rules: RouteRuleConfig) => boolean
  /** `resolvedPath` is the full route the page is reachable by, unlike the possibly relative `page.path`. */
  mark: (page: NuxtPage, covered: boolean, resolvedPath: string) => void
  /** Excluded pages count as uncovered, which also keeps every ancestor that renders them. */
  filter?: (page: NuxtPage) => boolean
}

/**
 * Mark every page that route rules guarantee is never rendered in one of the two
 * bundles, so `normalizeRoutes` can stub its component out of that bundle.
 *
 * A page qualifies only when every path it can be reached by is covered: its
 * canonical path, each alias, and the whole subtree below it. Anything that
 * cannot be proven statically counts as uncovered.
 */
export function markPagesCoveredByRouteRule (pages: NuxtPage[], nitro: NitroInstance, options: RouteRuleCoverageOptions): boolean {
  const { matching } = options
  const { paramRE } = matching
  const routes = matching.resolveServerRoutes(nitro)
  if (!routes) { return false }

  const routeRules = matching.createRawRouter(routes)
  const PROBE_SEGMENT = createProbeSegment(routeRules.routes)
  const isPathCovered = (path: string) =>
    options.isCovered(defu({} as RouteRuleConfig, ...routeRules.matchAll('', path).reverse()))

  // A dynamic pattern serves a subset of the region below its first dynamic
  // segment (`/products/*` and `/products/*/reviews` both live under
  // `/products`), so it only counts when that whole region is covered with no
  // more specific rule carving out an exception.
  function patternIsCovered (pattern: string): boolean {
    const segments = pattern.split('/').map(segment => segmentToProbe(segment, PROBE_SEGMENT, paramRE))
    const dynamicAt = segments.findIndex(segment => segment.dynamic)
    if (dynamicAt === -1) {
      const path = segments.map(segment => segment.probe).join('/')
      return isPathCovered(path.length > 1 ? path.replace(TRAILING_SLASH_RE, '') : path)
    }
    const prefix = segments.slice(0, dynamicAt).map(segment => segment.probe).join('/') || '/'
    const probe = (prefix === '/' ? '' : prefix) + '/' + PROBE_SEGMENT
    if (!isPathCovered(probe)) { return false }
    // rule keys are raw rou3 patterns, so the region filter compares them against the raw prefix
    const rawPrefix = pattern.split('/').slice(0, dynamicAt).join('/') || '/'
    const within = rawPrefix === '/' ? '/' : rawPrefix + '/'
    for (const { route } of routeRules.routes) {
      if (route !== rawPrefix && !route.startsWith(within)) { continue }
      if (route.split('/').some(segment => segmentToProbe(segment, PROBE_SEGMENT, paramRE).constrained)) { return false }
      if (!isPathCovered(patternToProbePath(route, PROBE_SEGMENT, paramRE))) { return false }
    }
    return true
  }

  // A Vue Router path collapses to several rou3 patterns when it contains finite
  // alternations, and all of them have to be covered.
  function pathIsCovered (path: string): boolean {
    const { patterns } = vueRouterToRou3(path, { collapse: true })
    return patterns.length > 0 && patterns.every(pattern => patternIsCovered(matching.encodeRoutePattern(pattern)))
  }

  function markPages (pages: NuxtPage[], prefixes: string[]): boolean {
    let allCovered = true
    for (const page of pages) {
      // child paths are relative to their parent unless declared absolute
      const resolvePaths = (p: string) => p.startsWith('/') ? [p] : prefixes.map(prefix => joinURL(prefix, p))
      const paths = resolvePaths(page.path)
      const aliases = toArray(page.alias || []).flatMap(resolvePaths)
      const allPaths = [...new Set([...paths, ...aliases])]
      let covered = options.filter?.(page) === false
        ? false
        : allPaths.every(pathIsCovered)
      if (page.children?.length) {
        covered = markPages(page.children, allPaths) && covered
      }
      options.mark(page, covered, paths[0]!)
      allCovered &&= covered
    }
    return allCovered
  }

  return markPages(pages, ['/'])
}
