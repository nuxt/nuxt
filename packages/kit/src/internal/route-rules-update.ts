import type { NitroInstance, Nuxt } from '@nuxt/schema'
import { defu } from 'defu'
import { getNitroVersion, readNuxtVersion } from '../compatibility.ts'
import { bundlerDiagnostics } from '../diagnostics/bundler.ts'
import type { NitroRouteConfig } from '../nitro-types.ts'
import { assignCspRouteRuleIds } from './csp.ts'
import { assertSupportedRouteRuleKey, normalizeAppMiddlewareRules } from './route-rules.ts'

/**
 * What a write of route rules comes from.
 *
 * `app` is what Nuxt derives from the application itself: `defineRouteRules` supplies its whole
 * set each time, so a write replaces the previous one. `module` is what a module supplies through
 * `updateRouteRules`: a write carries only what that module means to set, so writes accumulate.
 *
 * @internal
 */
export type RouteRuleWriter = 'app' | 'module'

interface RouteRulesComposition {
  /** What each pattern held before anything was written for it, or `undefined` where it held nothing. */
  base: Map<string, NitroRouteConfig | undefined>
  writers: Record<RouteRuleWriter, Record<string, NitroRouteConfig>>
}

const compositions = new WeakMap<Nuxt, RouteRulesComposition>()

function getComposition (nuxt: Nuxt): RouteRulesComposition {
  let composition = compositions.get(nuxt)
  if (!composition) {
    composition = { base: new Map(), writers: { app: {}, module: {} } }
    compositions.set(nuxt, composition)
  }
  return composition
}

/**
 * Write route rules, keyed by route pattern.
 *
 * The rules a pattern receives are composed from everything that supplies rules for it, so a write
 * never discards another writer's: the app's rules win over a module's, and both win over what the
 * configuration holds. Until the build has a server to apply them to, the rules join the
 * configuration in `nuxt.options.routeRules`. Afterwards they are applied to the running server,
 * which re-resolves the routes that match them, and the returned promise resolves once it has.
 * Once there is a server, a key the route-rule matchers do not support throws.
 *
 * @internal
 */
export function writeRouteRules (nuxt: Nuxt, writer: RouteRuleWriter, routeRules: Record<string, NitroRouteConfig>): void | Promise<void> {
  const composition = getComposition(nuxt)
  const nitro = (nuxt as any)._nitro as NitroInstance | undefined
  let applied: Record<string, NitroRouteConfig>
  if (nitro) {
    const star = getNitroVersion(nuxt) === 2 ? 'segment' : 'any'
    for (const route in routeRules) {
      assertSupportedRouteRuleKey(route, star)
    }
    applied = (nitro.options as { routeRules?: Record<string, NitroRouteConfig> }).routeRules ?? {}
  } else {
    nuxt.options.routeRules ||= {}
    applied = nuxt.options.routeRules as Record<string, NitroRouteConfig>
  }

  // Nitro v3 reads only `redirect.status`, and rules written to its running server skip the
  // configuration pass that renames the Nitro v2 `statusCode`
  const renameStatusCodes = !!nitro && getNitroVersion(nuxt) === 3
  const written: Record<string, NitroRouteConfig> = {}
  const renamedStatusCodes: string[] = []
  for (const route in routeRules) {
    const rule = written[route] = { ...routeRules[route] }
    if (renameStatusCodes && renameRedirectStatusCode(rule)) {
      renamedStatusCodes.push(route)
    }
  }

  const previous = composition.writers[writer]
  composition.writers[writer] = writer === 'app' ? written : defu(written, foldSupersededShorthands(written, previous))

  const updates: Record<string, NitroRouteConfig> = {}
  const removals: string[] = []
  // a module write accumulates, so the patterns it does not write keep the composition they have
  const routes = writer === 'app'
    ? [...new Set([...Object.keys(previous), ...Object.keys(routeRules)])]
    : Object.keys(routeRules)
  for (const route of routes) {
    if (!composition.base.has(route)) {
      composition.base.set(route, applied[route])
    }
    const composed = composeRouteRules(composition, route, renameStatusCodes)
    if (composed) {
      updates[route] = composed
    } else {
      removals.push(route)
    }
  }

  if (!nitro) {
    for (const route of removals) {
      delete applied[route]
    }
    for (const [route, rules] of Object.entries(updates)) {
      applied[route] = rules
    }
    if (hasCspRuleEntries(applied)) {
      assignCspRouteRuleIds(nuxt, applied as Record<string, Record<string, any>>)
    }
    return
  }

  const routeRulesToApply: Record<string, NitroRouteConfig> = { ...applied }
  normalizeAppMiddlewareRules(routeRulesToApply)
  for (const route of removals) {
    delete routeRulesToApply[route]
  }
  for (const [route, rules] of Object.entries(updates)) {
    routeRulesToApply[route] = rules
  }
  if (hasCspRuleEntries(routeRulesToApply)) {
    assignCspRouteRuleIds(nuxt, routeRulesToApply as Record<string, Record<string, any>>)
  }
  if (renamedStatusCodes.length) {
    warnRenamedStatusCodes(nuxt, renamedStatusCodes)
  }
  return applyToServer(nitro, routeRulesToApply)
}

function hasCspRuleEntries (rules: Record<string, NitroRouteConfig>): boolean {
  for (const key in rules) {
    const rule = rules[key] as Record<string, unknown> | undefined
    if (rule && typeof rule === 'object' && ('csp' in rule || '~cspRules' in rule)) {
      return true
    }
  }
  return false
}

/**
 * The rules a pattern receives: what each writer supplies for it, over what it held before.
 * `undefined` when nothing supplies any, which leaves the pattern without rules.
 */
function composeRouteRules (composition: RouteRulesComposition, route: string, renameStatusCodes: boolean): NitroRouteConfig | undefined {
  const { base, writers } = composition
  const app = writers.app[route]
  const fromModule = writers.module[route]
  const configured = base.get(route)
  if (!app && !fromModule && !configured) {
    return undefined
  }
  // rules written before the server started, and the configured ones, can still hold `statusCode`
  const normalize = (rule: NitroRouteConfig) => {
    const normalized = normalizeRouteRule(rule)
    if (renameStatusCodes) {
      renameRedirectStatusCode(normalized)
    }
    return normalized
  }
  return defu(
    app && normalize(app),
    fromModule && normalize(fromModule),
    configured && normalize(configured),
  ) as NitroRouteConfig
}

/**
 * A module's earlier rules, with the `swr` of each pattern a write gives a `cache` (and no `swr`)
 * folded into the `cache` it means, so the written `cache` merges over it.
 */
function foldSupersededShorthands (written: Record<string, NitroRouteConfig>, previous: Record<string, NitroRouteConfig>): Record<string, NitroRouteConfig> {
  const folded = { ...previous }
  for (const route in written) {
    const rule = written[route]!
    if (rule.cache !== undefined && rule.swr === undefined && folded[route]?.swr !== undefined) {
      folded[route] = foldSwrIntoCache(folded[route]!)
    }
  }
  return folded
}

function renameRedirectStatusCode (rule: Record<string, any>): boolean {
  const redirect = rule.redirect
  if (!redirect || typeof redirect !== 'object' || !('statusCode' in redirect)) {
    return false
  }
  const { statusCode, ...rest } = redirect as { statusCode?: number, status?: number, to: string }
  rule.redirect = { ...rest, status: rest.status ?? statusCode }
  return true
}

function warnRenamedStatusCodes (nuxt: Nuxt, routes: string[]): void {
  const nuxt4Host = !!readNuxtVersion(nuxt)?.startsWith('4.')
  const legacy = (nuxt.options as { nitroLegacy?: unknown }).nitroLegacy
  // `statusCode` is the documented spelling on a Nuxt 4 host with the legacy Nitro config enabled
  if (nuxt4Host && (legacy === true || (!!legacy && typeof legacy === 'object' && (legacy as { config?: boolean }).config !== false))) {
    return
  }
  bundlerDiagnostics.NUXT_B7026({ count: routes.length, routes: routes.map(route => `\`${route}\``).join('\n  - '), nitro2: nuxt4Host })
}

/**
 * A rule in the shape the server keeps: `swr` written as the `cache` it means, then removed, and
 * `appMiddleware` expanded to the record of names its runtime matches against. A `swr` left in a
 * rule makes the server replace that rule's `cache` with the shorthand's own.
 */
function normalizeRouteRule (rule: NitroRouteConfig): Record<string, any> {
  return expandAppMiddleware(foldSwrIntoCache(rule))
}

function foldSwrIntoCache (rule: NitroRouteConfig): Record<string, any> {
  const folded: Record<string, any> = { ...rule }
  if (folded.swr === false) {
    folded.cache = folded.cache ? { ...folded.cache, swr: false } : false
  } else if (folded.swr !== undefined) {
    folded.cache = { ...folded.cache, swr: true, ...typeof folded.swr === 'number' ? { maxAge: folded.swr } : {} }
  }
  delete folded.swr
  return folded
}

function expandAppMiddleware (rule: Record<string, any>): Record<string, any> {
  const record = { rule }
  normalizeAppMiddlewareRules(record)
  return record.rule!
}

async function applyToServer (nitro: NitroInstance, routeRules: Record<string, NitroRouteConfig>): Promise<void> {
  await nitro.updateConfig({ routeRules: routeRules as Record<string, any> })
  ;(nitro as { routing?: { sync: () => void } }).routing?.sync()
}
