import type { NitroInstance, Nuxt, NuxtPage, RouteRuleConfig } from 'nuxt/schema'
import { relative } from 'pathe'
import { defu } from 'defu'
import { vueRouterToRou3 } from 'unrouting'
import { getRouteRulesMatching, pageDiagnostics } from '@nuxt/kit/internal'
import type { RouteRulesMatching } from '@nuxt/kit/internal'
import { resolvePageRoutes } from './route-patterns.ts'

/**
 * Find the pages that `noScripts` or `ssr: false` route rules restrict to a single environment,
 * and record their source files in `nuxt.options._noScriptsPageSources` and
 * `nuxt.options._spaOnlyPageSources`.
 */
export function markPagesForRouteRules (nuxt: Nuxt, pages: NuxtPage[], nitro: NitroInstance | undefined) {
  const restrictedPages = new Map<NuxtPage, 'noScripts' | 'spaOnly'>()
  if (!nitro) { return restrictedPages }

  const matching = getRouteRulesMatching(nuxt)
  const fold = !nuxt.options.router.options.sensitive
  markPagesCoveredByRouteRule(pages, nitro, {
    matching,
    fold,
    rule: 'noScripts',
    isCovered: rules => !!rules.noScripts,
    mark: (page, covered) => {
      if (covered) { restrictedPages.set(page, 'noScripts') }
    },
  })

  // server components render on the server by definition, whatever `ssr` says
  const conflicting: string[] = []
  markPagesCoveredByRouteRule(pages, nitro, {
    matching,
    fold,
    rule: 'ssr',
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

/**
 * Derive a segment that only a dynamic token can match, from a character no route rule contains.
 * Any longer text could satisfy the literal part of a rule segment, such as the `_` in `/_:id`.
 */
function createProbeSegment (routes: readonly { route: string }[]): string {
  // start of the Unicode private use area
  let code = 0xE000
  while (routes.some(({ route }) => route.includes(String.fromCharCode(code)))) { code++ }
  return String.fromCharCode(code)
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
      // beside literal text a wildcard may match nothing, which a single probe cannot represent
      if (length < segment.length) { constrained = true }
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
    if (ROU3_MODIFIER_RE.test(segment.slice(index))) {
      constrained = true
      index++
    }
  }
  return { probe, dynamic, constrained }
}

const TRAILING_SLASH_RE = /\/$/
const ENCODED_SLASH_RE = /%2f/i

export interface RouteRuleCoverageOptions {
  matching: RouteRulesMatching
  fold?: boolean
  /** The route rule that decides coverage. Rules that do not set it are ignored. */
  rule: 'noScripts' | 'ssr'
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
  const { matching, fold = false } = options
  const { paramRE } = matching
  const routes = matching.resolveServerRoutes(nitro)
  if (!routes) { return false }

  // Put the rules and pages in the same form before inserting the probe.
  // Encoding the probe itself would let a literal `%` match the start of its escape.
  const routeRules = matching.createRawRouter(routes.map((entry) => {
    const { method, path } = matching.parseRoute(entry)
    return { method, route: matching.encodeRoutePattern(path, fold), data: entry.data }
  }))
  const PROBE_SEGMENT = createProbeSegment(routeRules.routes)
  const isPathCovered = (path: string) =>
    options.isCovered(defu({} as RouteRuleConfig, ...routeRules.matchAll('', path).reverse()))

  const toProbe = (segment: string) => segmentToProbe(segment, PROBE_SEGMENT, paramRE)
  let longestRule = 0
  const rules = routeRules.routes.filter(({ data }) => data[options.rule] !== undefined).map(({ route, data }) => {
    const parts = route.replace(TRAILING_SLASH_RE, '').split('/')
    longestRule = Math.max(longestRule, parts.length)
    const segments = parts.map(toProbe)
    // Constraints and param modifiers can change how many segments a rule
    // consumes. Only its literal prefix can safely rule out an overlap.
    const prefix = segments.some(segment => segment.constrained)
      ? segments.slice(0, segments.findIndex(segment => segment.dynamic))
      : undefined
    const wildcard = parts.findIndex(part => part.startsWith('**'))
    // Unlike SSR, scripts can be re-enabled by a different reading of the same URL.
    const alternate = options.rule === 'noScripts' && data.noScripts === false
    return { segments, prefix, alternate, wildcard: wildcard === -1 ? parts.indexOf('*') : wildcard }
  })

  function depthIsCovered (page: string[]): boolean {
    if (!isPathCovered(page.join('/') || '/')) { return false }
    const firstParam = page.indexOf(PROBE_SEGMENT)
    for (const { segments, wildcard, prefix, alternate } of rules) {
      const extra = page.length - segments.length
      // Reading %2F as a separator and collapsing repeated slashes can change
      // a param's depth. Compare the fixed parts on either side. A wildcard
      // covering the whole tail already participated in the lookup above.
      if (alternate && firstParam !== -1 && (wildcard === -1 || wildcard > firstParam)) {
        const lastParam = wildcard === -1 ? page.lastIndexOf(PROBE_SEGMENT) : page.length - 1
        if (page.every((part, i) => {
          if (i >= firstParam && i <= lastParam) { return true }
          const segment = segments[i < firstParam ? i : i - extra]
          return segment?.dynamic || segment?.probe === part
        })) { return false }
      }
      if (prefix) {
        if (prefix.every((segment, i) => page[i] === PROBE_SEGMENT || page[i] === segment.probe)) { return false }
        continue
      }
      // Align both sides of a wildcard with the page. The router decides whether
      // a single `*` can actually span this many segments on the current server.
      if (wildcard === -1 ? extra !== 0 : extra < -1) { continue }
      // Keep the page's literals and fill its dynamic slots with the rule's
      // literals, e.g. /blog/:slug and /:section/edit intersect at /blog/edit.
      let probe: string[] | undefined
      let overlaps = true
      for (const [i, segment] of segments.entries()) {
        if (i === wildcard) { continue }
        const index = wildcard !== -1 && i > wildcard ? i + extra : i
        if (page[index] === PROBE_SEGMENT && segment.probe !== PROBE_SEGMENT) {
          probe ||= page.slice()
          probe[index] = segment.probe
        } else if (!segment.dynamic && segment.probe !== page[index]) {
          overlaps = false
          break
        }
      }
      if (overlaps && probe && !isPathCovered(probe.join('/') || '/')) { return false }
    }
    return true
  }

  function patternIsCovered (pattern: string): boolean {
    // A literal %2F can also be read as a separator, so any exception might apply.
    if (ENCODED_SLASH_RE.test(pattern) && rules.some(rule => rule.alternate)) { return false }
    const parts = pattern.replace(TRAILING_SLASH_RE, '').split('/')
    const catchAll = parts.at(-1) === '**'
    if (catchAll) { parts.pop() }
    const segments = parts.map(toProbe)
    const page = segments.map(segment => segment.probe)
    if (!catchAll) {
      return segments.some(segment => segment.dynamic) ? depthIsCovered(page) : isPathCovered(page.join('/') || '/')
    }
    // A catch-all includes its base. Fixed-length rules can cover consecutive
    // depths, so also check one level beyond the longest rule.
    do {
      if (!depthIsCovered(page)) { return false }
      page.push(PROBE_SEGMENT)
    } while (page.length <= longestRule + 1)
    return true
  }

  // A Vue Router path collapses to several rou3 patterns when it contains finite
  // alternations, and all of them have to be covered.
  function pathIsCovered (path: string): boolean {
    const { patterns } = vueRouterToRou3(path, { collapse: true })
    return patterns.length > 0 && patterns.every(pattern => patternIsCovered(matching.encodeRoutePattern(pattern, fold)))
  }

  function markPages (pages: NuxtPage[], prefixes: string[]): boolean {
    let allCovered = true
    for (const page of pages) {
      const allPaths = [...resolvePageRoutes(page, prefixes)]
      let covered = options.filter?.(page) === false
        ? false
        : allPaths.every(pathIsCovered)
      if (page.children?.length) {
        covered = markPages(page.children, allPaths) && covered
      }
      options.mark(page, covered, allPaths[0]!)
      allCovered &&= covered
    }
    return allCovered
  }

  return markPages(pages, ['/'])
}
