import { pathToFileURL } from 'node:url'
import { assertCaseIndependentRouteRuleKey, bundlerDiagnostics, createNormalizedRouteRulesRouter, dynamicGeneratedPayloadKeys, foldRouteCase, foldRouteRulePath, foldRouteRulePattern, normalizeRouteRuleLookupPath, normalizeRouteRules, routePathReadings, toPayloadRouteRuleKey } from '@nuxt/kit/internal'
import { defu } from 'defu'
import { resolveModulePath } from 'exsolve'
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

/** The routes nitro dispatches to the app renderer. */
function rendererRoutes (nitro: Nitro): string[] {
  const renderer = nitro.options.renderer?.handler?.replace(/\\/g, '/')
  if (!renderer) { return [] }
  const routes = nitro.routing.routes.routes.filter(route => [route.data].flat().some(handler => handler.handler === renderer))
  return [...new Set(routes.map(route => handlerRouteKey([route.data].flat()[0]!)))]
}

/** The route and method of the handler data `findRoute` returns, as one string. */
function handlerRouteKey (data: { route?: string, method?: string }): string {
  return `${data.method || ''} ${data.route}`
}

/**
 * The route rules a payload URL is matched against when it is the payload of a page,
 * keyed by {@link toPayloadRouteRuleKey}. A rule authored for a payload URL is merged over the
 * page rule whose key lifts onto it.
 */
function toPayloadRouteRules (routeRules: RouteRules, fold: boolean, payloadFilename: string): RouteRules {
  const lifted: Record<string, Record<string, unknown>> = {}
  const kept: Array<[string, Record<string, unknown>]> = []
  for (const [key, rules] of Object.entries(routeRules)) {
    const payloadKey = toPayloadRouteRuleKey(key, fold, 'any', payloadFilename)
    if (payloadKey === key) {
      kept.push([key, rules as Record<string, unknown>])
    } else {
      lifted[payloadKey] = mergeRules(lifted[payloadKey], rules as Record<string, unknown>)
    }
  }
  for (const [key, rules] of kept) {
    const merged = mergeRules(lifted[key], rules)
    // folding merges equivalent keys in order, so an authored payload rule goes last to take precedence
    delete lifted[key]
    lifted[key] = merged
  }
  return lifted as RouteRules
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
  /** The file name of a page payload, `_payload.js` when JSON payloads are disabled. Defaults to `_payload.json`. */
  payloadFilename?: string
  /** When a payload URL can match the rules of its page: on every request, only when prerendering, or never. Defaults to every request. */
  payloadRequests?: () => 'always' | 'prerender' | 'never'
}

/**
 * Rewrite nitro's route rule lookup. Payload rules derived from page rules with a dynamic segment are left out, and the
 * payload URL of a page whose rules extract a payload matches the rules in
 * {@link toPayloadRouteRules} at the payload path `setPayloadPathResolver` resolves it to, unless nitro
 * dispatches it to a handler other than the app renderer. With `fold`, a request also matches
 * rules whose pattern differs from its path only in casing: rules are resolved from the table of
 * patterns as written unless a table of folded patterns matches more of them. `getServedRouteRules`
 * resolves the rules a request path matches as written, without the alternate readings h3 merges in,
 * and `getServedReadingRouteRules` the rules of each reading of a request path: those the path
 * resolves to as written, then those h3 applies to a request for each reading it matches
 * (`alternatePathReadings`) and for each other {@link routePathReadings}, which the app's route
 * rules matcher reads.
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
        const { compileFindRouteRules, compileHandlersImport } = await importRouteRulesCompiler()
        const generated = dynamicGeneratedPayloadKeys(options.generatedPayloadKeys())
        const rules = Object.fromEntries(Object.entries(nitro.options.routeRules || {}).filter(([key]) => !generated.has(key))) as RouteRules
        const payloadFilename = options.payloadFilename ?? '_payload.json'
        const payloadRequests = options.payloadRequests?.() ?? 'always'
        const payloadRules = payloadRequests === 'never' ? undefined : toPayloadRouteRules(rules, options.fold, payloadFilename)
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
          if (payloadRules) {
            lines.push(
              `const findPayloadRouteRules = ${compileFindRouteRules(withFoldedRules(payloadRules), compileOptions)}`,
              `const findFoldedPayloadRouteRules = ${compileFindRouteRules(foldRouteRules(payloadRules), foldedOptions)}`,
              `const findPayloadRequestRouteRules = /* @__PURE__ */ withFolded(findPayloadRouteRules, findFoldedPayloadRouteRules)`,
            )
          }
        } else {
          lines.push(`const findRequestRouteRules = ${compileFindRouteRules(rules, compileOptions)}`)
          if (payloadRules) {
            lines.push(`const findPayloadRequestRouteRules = ${compileFindRouteRules(payloadRules, compileOptions)}`)
          }
        }
        if (!payloadRules) {
          lines.push(
            `export const setPayloadPathResolver = () => {}`,
            `export const findRouteRules = findRequestRouteRules`,
          )
        } else {
          lines.push(
            `const RENDERER_ROUTES = ${JSON.stringify(rendererRoutes(nitro))}`,
            FIND_ROUTE_EXPORT_RE.test(code)
              ? `const findHandlerRoute = (method, path) => { const route = findRoute(method, path); return method === 'HEAD' && !route?.data.method ? findRoute('GET', path) : route }`
              : `const findHandlerRoute = () => undefined`,
            `const handlerRouteKey = ${handlerRouteKey.toString()}`,
            `const isRendererRequest = (method, path) => { const route = findHandlerRoute(method, path); return !!route && RENDERER_ROUTES.includes(handlerRouteKey(route.data)) }`,
            `let resolvePayloadPath = () => undefined`,
            `export const setPayloadPathResolver = (resolver) => { resolvePayloadPath = resolver }`,
            `const findPayloadAwareRouteRules = (method, path) => {`,
            `  const payloadPath = path.endsWith(${JSON.stringify(`/${payloadFilename}`)}) && isRendererRequest(method, path) ? resolvePayloadPath(method, path) : undefined`,
            `  return payloadPath ? findPayloadRequestRouteRules(method, payloadPath) : findRequestRouteRules(method, path)`,
            `}`,
            `export const findRouteRules = ${payloadRequests === 'prerender' ? 'import.meta.prerender ? findPayloadAwareRouteRules : findRequestRouteRules' : 'findPayloadAwareRouteRules'}`,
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
          `export const getServedReadingRouteRules = (method, path) => {`,
          `  const readings = [path, ...(__nuxtAlternatePathReadings__(path) ?? [])]`,
          `  for (const reading of __nuxtRoutePathReadings__(path)) { if (!readings.includes(reading)) { readings.push(reading) } }`,
          `  matchRouteRules ??= __nuxtCreateMatcherFromFind__(findRouteRules)`,
          `  return [getServedRouteRules(method, path), ...readings.slice(1).map(reading => matchRouteRules(method, reading).routeRules)]`,
          `}`,
        )
        // the module is generated, so there is no source for a sourcemap to point at
        return { code: lines.join('\n'), map: { mappings: '' } }
      },
    },
  }
}

/** The route rules compiler of the h3 that nitro bundles. */
function importRouteRulesCompiler (): Promise<typeof import('h3/rules/compiler')> {
  const from = resolveModulePath('nitro/package.json', { from: import.meta.url })
  return import(pathToFileURL(resolveModulePath('h3/rules/compiler', { from })).href)
}
