import { pathToFileURL } from 'node:url'
import { assertCaseIndependentRouteRuleKey, bundlerDiagnostics, createNormalizedRouteRulesRouter, dynamicGeneratedPayloadKeys, foldRouteCase, foldRouteRulePath, foldRouteRulePattern, normalizeRouteRuleLookupPath, normalizeRouteRules, routePathReadings, toPayloadPageRouteRuleKey } from '@nuxt/kit/internal'
import { defu } from 'defu'
import { resolveModulePath } from 'exsolve'
import { routeNodeKeys } from 'rou3'
import type { Nitro, NitroConfig } from 'nitro/types'
import type { RouteRuleLayer } from 'h3/rules'

type RouteRules = NonNullable<NitroConfig['routeRules']>

/**
 * Rewrites `redirect.statusCode` to `redirect.status`, with one warning listing the routes.
 *
 * The nitro v2 spelling is silently ignored by the version Nuxt now builds on, which would turn
 * a configured redirect status into a default without any indication. On a Nuxt 4 host it is the
 * documented spelling, and nitro v2 ignores `status`, so it is rewritten without a warning while
 * `nitroLegacy.config` is on.
 */
export function normalizeLegacyRouteRules (routeRules: NitroConfig['routeRules'], options: { nuxt4Host?: boolean, legacyConfig?: boolean } = {}): void {
  const routes: string[] = []
  for (const route in routeRules) {
    const redirect = routeRules[route]?.redirect
    if (!redirect || typeof redirect !== 'object' || !('statusCode' in redirect)) { continue }

    const { statusCode, ...rest } = redirect as { statusCode?: number, status?: number, to: string }
    routeRules[route]!.redirect = { ...rest, status: rest.status ?? statusCode }
    routes.push(`\`${route}\``)
  }
  if (routes.length > 0 && !(options.nuxt4Host && options.legacyConfig)) {
    bundlerDiagnostics.NUXT_B7026({ count: routes.length, routes: routes.join('\n  - '), nitro2: !!options.nuxt4Host })
  }
}

const ISLAND_ROUTE = '/__nuxt_island/**'

/**
 * Key cached island responses on the query that carries their props, which a cached route
 * otherwise drops before the handler runs.
 */
export function keepCachedIslandQuery (nitroConfig: Pick<NitroConfig, 'routeRules'>, fold: boolean): void {
  const routes = Object.entries(normalizeRouteRules(nitroConfig.routeRules)).map(([route, data]) => ({ route, method: '', data }))
  const matched = createNormalizedRouteRulesRouter(routes, '', fold).matchAll('', normalizeRouteRuleLookupPath('/__nuxt_island/_.json', fold))
  const { cache } = defu({}, ...matched.reverse()) as { cache?: false | { allowQuery?: unknown } }
  if (!cache || cache.allowQuery !== undefined) { return }
  nitroConfig.routeRules ||= {}
  nitroConfig.routeRules[ISLAND_ROUTE] = defu(nitroConfig.routeRules[ISLAND_ROUTE], { cache: { allowQuery: true } })
}

/**
 * Re-key route rules by their folded pattern. Rules whose keys fold together are merged, with
 * object options merged one level deep and later keys taking precedence.
 */
function foldRouteRules (routeRules: NitroConfig['routeRules']): RouteRules {
  const folded: Record<string, Record<string, unknown>> = {}
  for (const key in routeRules) {
    assertCaseIndependentRouteRuleKey(key)
    const foldedKey = foldRouteRulePattern(key)
    folded[foldedKey] = mergeRules(folded[foldedKey], (routeRules[key] || {}) as Record<string, unknown>)
  }
  return folded as RouteRules
}

/** Give each rule the rules of every key that folds together with its own. */
function withFoldedRules (routeRules: RouteRules): RouteRules {
  const folded = foldRouteRules(routeRules)
  return Object.fromEntries(Object.keys(routeRules).map(key => [key, folded[foldRouteRulePattern(key)]])) as RouteRules
}

function isObject (value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object'
}

function withRequestBases (layers: RouteRuleLayer[], path: string): RouteRuleLayer[] {
  return layers.map((layer) => {
    const rules = Array.isArray(layer.data) ? layer.data : layer.data.rules
    const entries = rules.map((entry) => {
      if (entry.name !== 'redirect' && entry.name !== 'proxy') { return entry }
      const options = entry.options
      if (!isObject(options) || typeof options.base !== 'string' || !options.base || /[:*()\\]/.test(options.base)) { return entry }
      const base = path.split('/', options.base.split('/').length).join('/')
      return base === options.base ? entry : { ...entry, options: { ...options, base } }
    })
    return { ...layer, data: Array.isArray(layer.data) ? entries : { ...layer.data, rules: entries } }
  })
}

const ROUTING_ID = '#nitro/virtual/routing'
const FIND_ROUTE_RULES_EXPORT = 'export const findRouteRules = '
const FIND_ROUTE_EXPORT_RE = /^export const findRoute = /m

type HandlerRoutes = Nitro['routing']['routes']['routes']

/**
 * The routes nitro dispatches only to the app renderer, and those whose handlers are the app
 * renderer and other handlers, which nitro merges into one chain on the method-less root catch-all route.
 */
function rendererRoutes (nitro: Nitro, normalizeRoute: (route: string) => string): { renderer: string[], shared: string[] } {
  const renderer = nitro.options.renderer?.handler?.replace(/\\/g, '/')
  if (!renderer) { return { renderer: [], shared: [] } }
  const routes = nitro.routing.routes.routes
  const isRenderer = (route: HandlerRoutes[number]) => [route.data].flat().some(handler => handler.handler === renderer)
  const chain = routes.filter(route => !route.method && routeNodeKeys(normalizeRoute(route.route)).includes('/**'))
  const shared = chain.flatMap(route => [route.data].flat()).length > 1 && chain.some(isRenderer) ? chain : []
  const keys = (routes: HandlerRoutes) => [...new Set(routes.map(route => handlerRouteKey([route.data].flat()[0]!)))]
  return { renderer: keys(routes.filter(route => isRenderer(route) && !shared.includes(route))), shared: keys(shared) }
}

/** The route and method of the handler data `findRoute` returns, as one string. */
function handlerRouteKey (data: { route?: string, method?: string }): string {
  return `${data.method || ''} ${data.route}`
}

/**
 * The route rules the page of a payload URL is matched against: the page rules, with each rule
 * authored for a payload URL also keyed by {@link toPayloadPageRouteRuleKey}. The rules authored for
 * the payload URLs of a page pattern are merged in order over the page rules of that pattern. Rules
 * in `generated`, derived from page rules, stay page rules. Returns `undefined` when no rule is
 * authored for a payload URL, so the page rules apply as they are.
 */
function toPayloadPageRouteRules (routeRules: RouteRules, generated: Set<string>, fold: boolean, payloadFilename: string): RouteRules | undefined {
  const patternOf = (key: string) => fold ? foldRouteRulePattern(key) : key
  const authored: Record<string, Record<string, unknown>> = {}
  const pages: string[] = []
  for (const key in routeRules) {
    const page = generated.has(key) ? undefined : toPayloadPageRouteRuleKey(key, fold, 'any', payloadFilename)
    if (page === undefined) { continue }
    authored[patternOf(page)] = mergeRules(authored[patternOf(page)], routeRules[key] as Record<string, unknown>)
    pages.push(page)
  }
  if (!pages.length) { return }
  const merged = { ...fold ? withFoldedRules(routeRules) : routeRules } as Record<string, Record<string, unknown>>
  for (const page of pages) {
    const rule = mergeRules(merged[page], authored[patternOf(page)]!)
    // folding merges equivalent keys in order, so a page key with authored payload rules goes last to take precedence
    delete merged[page]
    merged[page] = rule
  }
  return merged as RouteRules
}

function mergeRules (existing: Record<string, unknown> | undefined, incoming: Record<string, unknown>): Record<string, unknown> {
  if (!existing) { return incoming }
  const merged = { ...existing }
  for (const [name, options] of Object.entries(incoming)) {
    merged[name] = isObject(merged[name]) && isObject(options) ? { ...merged[name], ...options } : options
  }
  return merged
}

export interface RouteRulesRoutingOptions {
  /** Whether a request also matches rules whose pattern differs from its path only in casing. */
  fold: boolean
  /** The keys of the payload rules the server builder derived from page rules. */
  generatedPayloadKeys: () => string[] | undefined
  /** The keys in `generatedPayloadKeys` derived only from page rules with a dynamic segment. */
  dynamicPayloadKeys?: () => string[] | undefined
  /** The file name of a page payload, `_payload.js` when JSON payloads are disabled. Defaults to `_payload.json`. */
  payloadFilename?: string
  /** When a payload URL can match the rules of its page: on every request, only when prerendering, or never. Defaults to every request. */
  payloadRequests?: () => 'always' | 'prerender' | 'never'
}

/**
 * Rewrite nitro's route rule lookup. Payload rules derived from page rules with a dynamic segment are left out, and the
 * payload URL of a page whose rules extract a payload matches the rules in
 * {@link toPayloadPageRouteRules} at the page path `setPayloadPageResolver` resolves it to, unless nitro
 * dispatches it to a handler other than the app renderer. A payload URL nitro dispatches to a chain of
 * the app renderer and other handlers matches the rules of the request path, and the rules at its
 * page path are one more of its readings. With `fold`, a request also matches
 * rules whose pattern differs from its path only in casing: rules are resolved from the table of
 * patterns as written unless a table of folded patterns matches more of them. `getServedRouteRules`
 * resolves the rules a request path matches as written, without the alternate readings h3 merges in,
 * and `getServedReadingRouteRules` the rules of each reading of a request path: those the path
 * resolves to as written, then those h3 applies to a request for each reading it matches
 * (`alternatePathReadings`) and for each other {@link routePathReadings}, which the app's route
 * rules matcher reads, or those its `serve` argument returns for a request for each of them.
 */
export function routeRulesRoutingPlugin (getNitro: () => Nitro, options: RouteRulesRoutingOptions) {
  return {
    name: 'nuxt:route-rules-routing',
    transform: {
      filter: { id: /^#nitro\/virtual\/routing$/ },
      async handler (code: string, id: string) {
        if (id !== ROUTING_ID) { return }
        if (!code.includes(FIND_ROUTE_RULES_EXPORT)) {
          throw new Error(`[nuxt] Could not find \`findRouteRules\` in \`${ROUTING_ID}\` to match route rules.`)
        }

        const nitro = getNitro()
        const { compileFindRouteRules, compileHandlersImport } = await importNitroH3<typeof import('h3/rules/compiler')>('h3/rules/compiler')
        const generated = dynamicGeneratedPayloadKeys(options.generatedPayloadKeys(), options.dynamicPayloadKeys?.())
        const rules = Object.fromEntries(Object.entries(nitro.options.routeRules || {}).filter(([key]) => !generated.has(key))) as RouteRules
        const payloadFilename = options.payloadFilename ?? '_payload.json'
        const payloadRequests = options.payloadRequests?.() ?? 'always'
        const payloadPageRules = payloadRequests === 'never' ? undefined : toPayloadPageRouteRules(rules, new Set(options.generatedPayloadKeys()), options.fold, payloadFilename)
        const compileOptions = {
          runtimeRules: { cache: '#nitro/runtime/route-rule-handlers' },
          baseURL: nitro.options.baseURL || '',
          handlersImportName: '__nuxtRuleHandlers__',
          preMerge: true,
        }
        const lines = [
          code.replace(FIND_ROUTE_RULES_EXPORT, 'const findNitroRouteRules = '),
          compileHandlersImport(rules, compileOptions),
        ]
        if (options.fold) {
          const foldedOptions = { ...compileOptions, baseURL: foldRouteRulePattern(compileOptions.baseURL), handlersImportName: '__foldedRuleHandlers__' }
          const foldedRules = foldRouteRules(rules)
          lines.push(
            `const findPageRouteRules = ${compileFindRouteRules(withFoldedRules(rules), compileOptions)}`,
            compileHandlersImport(foldedRules, foldedOptions),
            `const findFoldedPageRouteRules = ${compileFindRouteRules(foldedRules, foldedOptions)}`,
            `const foldRouteCase = ${foldRouteCase.toString()}`,
            `const foldRouteRulePath = ${foldRouteRulePath.toString()}`,
            `const isObject = ${isObject.toString()}`,
            `const withRequestBases = ${withRequestBases.toString()}`,
            `const withFolded = (findSensitive, findFolded) => (method, path) => {`,
            `  const sensitive = findSensitive(method, path)`,
            `  const folded = findFolded(method, foldRouteRulePath(path))`,
            `  return folded.length > sensitive.length ? withRequestBases(folded, path) : sensitive`,
            `}`,
            `const findRequestRouteRules = withFolded(findPageRouteRules, findFoldedPageRouteRules)`,
          )
          if (payloadPageRules) {
            lines.push(
              `const findPayloadPageRouteRules = ${compileFindRouteRules(withFoldedRules(payloadPageRules), compileOptions)}`,
              `const findFoldedPayloadPageRouteRules = ${compileFindRouteRules(foldRouteRules(payloadPageRules), foldedOptions)}`,
              `const findPayloadRequestRouteRules = /* @__PURE__ */ withFolded(findPayloadPageRouteRules, findFoldedPayloadPageRouteRules)`,
            )
          }
        } else {
          lines.push(`const findRequestRouteRules = ${compileFindRouteRules(rules, compileOptions)}`)
          if (payloadPageRules) {
            lines.push(`const findPayloadRequestRouteRules = ${compileFindRouteRules(payloadPageRules, compileOptions)}`)
          }
        }
        if (payloadRequests !== 'never' && !payloadPageRules) {
          lines.push(`const findPayloadRequestRouteRules = findRequestRouteRules`)
        }
        if (payloadRequests === 'never') {
          lines.push(
            `export const setPayloadPageResolver = () => {}`,
            `export const findRouteRules = findRequestRouteRules`,
            `const findSharedPayloadRouteRules = () => []`,
          )
        } else {
          const { normalizeRoute } = await importNitroH3<typeof import('h3')>('h3')
          const { renderer, shared } = rendererRoutes(nitro, normalizeRoute)
          lines.push(
            `const RENDERER_ROUTES = ${JSON.stringify(renderer)}`,
            `const SHARED_RENDERER_ROUTES = ${JSON.stringify(shared)}`,
            FIND_ROUTE_EXPORT_RE.test(code)
              ? `const findHandlerRoute = findRoute`
              : `const findHandlerRoute = () => undefined`,
            `const handlerRouteKey = ${handlerRouteKey.toString()}`,
            `let resolvePayloadPage = () => undefined`,
            `export const setPayloadPageResolver = (resolver) => { resolvePayloadPage = resolver }`,
            `const findPayloadRequest = (method, path) => {`,
            `  if (${payloadRequests === 'prerender' ? '!import.meta.prerender || ' : ''}!path.endsWith(${JSON.stringify(`/${payloadFilename}`)})) { return }`,
            `  const route = findHandlerRoute(method, path)`,
            `  const key = route && handlerRouteKey(route.data)`,
            `  const shared = !!key && SHARED_RENDERER_ROUTES.includes(key)`,
            `  const page = (shared || (!!key && RENDERER_ROUTES.includes(key))) && resolvePayloadPage(method, path)`,
            `  return page ? { page, shared } : undefined`,
            `}`,
            `const findPayloadAwareRouteRules = (method, path) => {`,
            `  const payload = findPayloadRequest(method, path)`,
            `  return payload && !payload.shared ? findPayloadRequestRouteRules(method, payload.page) : findRequestRouteRules(method, path)`,
            `}`,
            `export const findRouteRules = findPayloadAwareRouteRules`,
            `const findSharedPayloadRouteRules = (method, path) => {`,
            `  const payload = findPayloadRequest(method, path)`,
            `  return payload?.shared ? [toServedRouteRules(findPayloadRequestRouteRules(method, payload.page))] : []`,
            `}`,
          )
        }
        lines.push(
          `import { alternatePathReadings as __nuxtAlternatePathReadings__, createMatcherFromFind as __nuxtCreateMatcherFromFind__, mergeMatchedRouteRules as __nuxtMergeMatchedRouteRules__ } from "h3/rules"`,
          `const __nuxtRoutePathReadings__ = ${routePathReadings.toString()}`,
          `const toServedRouteRules = (layers) => {`,
          `  const matched = __nuxtMergeMatchedRouteRules__(layers)`,
          `  const rules = {}`,
          `  for (const name in matched) { rules[name] = matched[name].options }`,
          `  return rules`,
          `}`,
          `export const getServedRouteRules = (method, path) => toServedRouteRules(findRouteRules(method, path))`,
          `let matchRouteRules`,
          `export const getServedReadingRouteRules = (method, path, serve) => {`,
          `  const readings = [path, ...(__nuxtAlternatePathReadings__(path) ?? [])]`,
          `  for (const reading of __nuxtRoutePathReadings__(path)) { if (!readings.includes(reading)) { readings.push(reading) } }`,
          `  matchRouteRules ??= __nuxtCreateMatcherFromFind__(findRouteRules)`,
          `  serve ??= (method, reading) => matchRouteRules(method, reading).routeRules`,
          `  return [getServedRouteRules(method, path), ...readings.slice(1).map(reading => serve(method, reading)), ...readings.flatMap(reading => findSharedPayloadRouteRules(method, reading))]`,
          `}`,
        )
        // the module is generated, so there is no source for a sourcemap to point at
        return { code: lines.join('\n'), map: { mappings: '' } }
      },
    },
  }
}

/** A module of the h3 that nitro bundles. */
function importNitroH3<T> (id: string): Promise<T> {
  const from = resolveModulePath('nitro/package.json', { from: import.meta.url })
  return import(pathToFileURL(resolveModulePath(id, { from })).href)
}
