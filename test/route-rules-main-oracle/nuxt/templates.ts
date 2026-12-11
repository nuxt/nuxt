// `routeRulesTemplate` and its helpers from packages/nuxt/src/core/templates.ts at c8b90672be, verbatim apart from imports.
import { resolveModulePath } from 'exsolve'
import { bundlerDiagnostics } from '@nuxt/kit/internal'
import type { Nuxt, NuxtTemplate } from 'nuxt/schema'

import { getRouteRulesMatching } from '../kit/route-rules-matching.ts'
import { isGeneratedPayloadRouteRule } from '../kit/route-rules.ts'

const defuPath = resolveModulePath('defu', { try: true, from: import.meta.url }) ?? 'defu'

const VALID_MANIFEST_KEYS = ['prerender', 'redirect', 'appMiddleware', 'appLayout', 'cache', 'isr', 'swr', 'ssr', 'noScripts']

/**
 * Route-rule keys already reported as colliding once normalised, so a collision is
 * reported once per build rather than once per compilation pass.
 */
const warnedKeyCollisions = new WeakMap<Nuxt, Set<string>>()

function serializeAppRouteRules (routeRules: Record<string, any>, isWildcardRedirect: (redirect: unknown) => boolean): string {
  return `{${Object.entries(routeRules)
    .filter(([name, value]) => value !== undefined && VALID_MANIFEST_KEYS.includes(name))
    .map(([name, value]) => {
      if (name === 'redirect') {
        const redirectOptions = value as { to: string, base?: string } | string
        value = typeof redirectOptions === 'string'
          ? redirectOptions
          : isWildcardRedirect(redirectOptions) ? { to: redirectOptions.to, base: redirectOptions.base ?? '' } : redirectOptions.to
      }
      if (name === 'appMiddleware') {
        const appMiddlewareOptions = value as string | string[] | Record<string, boolean>
        if (typeof appMiddlewareOptions === 'string') {
          value = { [appMiddlewareOptions]: true }
        } else if (Array.isArray(appMiddlewareOptions)) {
          const normalizedRules: Record<string, boolean> = {}
          for (const middleware of appMiddlewareOptions) {
            normalizedRules[middleware] = true
          }
          value = normalizedRules
        }
      }
      if (name === 'cache' || name === 'isr' || name === 'swr') {
        name = 'payload'
        value = Boolean(value)
      }
      return `${name}: ${JSON.stringify(value)}`
    }).join(',')
  }}`
}

export const routeRulesTemplate: NuxtTemplate = {
  filename: 'route-rules.mjs',
  // `defineRouteRules` is extracted from page sources, so without it route rules come only
  // from configuration
  dependsOn: (_change, { nuxt }) => !!nuxt.options.experimental.inlineRouteRules,
  getContents ({ nuxt }) {
    const matching = getRouteRulesMatching(nuxt)
    const allRoutes = matching.resolveRoutes(nuxt)
    for (const { route } of allRoutes) { matching.assertEncodingIndependentRouteRuleKey(route) }
    const routes = allRoutes
      .filter(route => route.route !== '/__nuxt_error' && !isGeneratedPayloadRouteRule(route, nuxt.options._payloadRouteRuleKeys) && VALID_MANIFEST_KEYS.some(key => route.data[key] !== undefined))
    const hasRedirects = `export const hasRedirects = ${routes.some(({ data }) => !!data.redirect)}`
    if (!routes.length) {
      return [hasRedirects, `export default () => ({})`].join('\n')
    }
    const merged = matching.resolvePageRoutes(routes)
    const isWildcardRedirect = (redirect: unknown) => matching.isWildcardRedirect(redirect)
    const serialize = (rules: Record<string, any>) => serializeAppRouteRules(rules, isWildcardRedirect)
    const wildcardRedirects = routes.some(({ data }) => isWildcardRedirect(data.redirect))
    const resolverCode = wildcardRedirects ? matching.genResolveWildcardRedirectCode() : ''
    if (merged.length === 1 && merged[0]!.route === '/**') {
      const rules = serialize(merged[0]!.data)
      return [
        hasRedirects,
        resolverCode,
        wildcardRedirects ? `export default path => resolveWildcardRedirect(${rules}, path)` : `export default () => (${rules})`,
      ].filter(Boolean).join('\n')
    }
    const fold = !nuxt.options.router.options.sensitive
    if (fold) {
      for (const { route } of routes) { matching.assertCaseIndependentRouteRuleKey(route) }
    }
    const warned = warnedKeyCollisions.get(nuxt) ?? warnedKeyCollisions.set(nuxt, new Set()).get(nuxt)!
    const router = matching.createRouter(routes, fold, (existing, route, key) => {
      if (warned.has(key)) { return }
      warned.add(key)
      bundlerDiagnostics.NUXT_B7022({ existing, route, canFold: fold })
    })
    return [
      hasRedirects,
      `import { defu } from ${JSON.stringify(defuPath)}`,
      `const matcher = ${router.compileToString({ matchAll: true, serialize })}`,
      matching.genNormalizePathCode(fold),
      resolverCode,
      wildcardRedirects
        ? `export default path => resolveWildcardRedirect(defu({}, ...matchAllRouteRules(path => matcher('', normalizePath(path)).map(r => r.data), path).reverse()), path)`
        : `export default path => defu({}, ...matchAllRouteRules(path => matcher('', normalizePath(path)).map(r => r.data), path).reverse())`,
    ].filter(Boolean).join('\n')
  },
}
