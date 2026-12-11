import type { NitroInstance, Nuxt } from '@nuxt/schema'
import { defu } from 'defu'
import type { NitroRouteConfig } from '../nitro-types.ts'
import { tryUseNitro } from '../nitro.ts'
import { normalizeAppMiddlewareRules } from './route-rules.ts'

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
 *
 * @internal
 */
export function writeRouteRules (nuxt: Nuxt, writer: RouteRuleWriter, routeRules: Record<string, NitroRouteConfig>): void | Promise<void> {
  const composition = getComposition(nuxt)
  const nitro = tryUseNitro()
  let applied: Record<string, NitroRouteConfig>
  if (nitro) {
    applied = (nitro.options as { routeRules?: Record<string, NitroRouteConfig> }).routeRules ?? {}
  } else {
    nuxt.options.routeRules ||= {}
    applied = nuxt.options.routeRules as Record<string, NitroRouteConfig>
  }

  const previous = composition.writers[writer]
  composition.writers[writer] = writer === 'app' ? { ...routeRules } : defu({ ...routeRules }, previous)

  const updates: Record<string, NitroRouteConfig> = {}
  const removals: string[] = []
  for (const route of new Set([...Object.keys(previous), ...Object.keys(composition.writers[writer])])) {
    if (!composition.base.has(route)) {
      composition.base.set(route, applied[route])
    }
    const composed = composeRouteRules(composition, route, !!nitro)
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
    return
  }

  // TODO: merge onto `nitro.options._config?.routeRules` instead, without pre-normalising,
  // once `nitro.updateConfig()` re-applies the route rules derived from `publicAssets`
  const routeRulesToApply: Record<string, NitroRouteConfig> = { ...applied }
  normalizeAppMiddlewareRules(routeRulesToApply)
  for (const route of removals) {
    delete routeRulesToApply[route]
  }
  for (const [route, rules] of Object.entries(updates)) {
    routeRulesToApply[route] = rules
  }
  return applyToServer(nitro, routeRulesToApply)
}

/**
 * The rules a pattern receives: what each writer supplies for it, over what it held before.
 * `undefined` when nothing supplies any, which leaves the pattern without rules.
 */
function composeRouteRules (composition: RouteRulesComposition, route: string, forServer: boolean): NitroRouteConfig | undefined {
  const { base, writers } = composition
  const app = writers.app[route]
  const fromModule = writers.module[route]
  const configured = base.get(route)
  if (!app && !fromModule && !configured) {
    return undefined
  }
  if (!forServer) {
    return defu(app, fromModule, configured) as NitroRouteConfig
  }
  return defu(
    app && normalizeServerRouteRule(app),
    fromModule && normalizeServerRouteRule(fromModule),
    configured && expandAppMiddleware({ ...configured }),
  ) as NitroRouteConfig
}

/**
 * A rule the app or a module writes, in the shape the server keeps: `swr` written as the `cache`
 * it means, `appMiddleware` expanded to the record of names its runtime matches against.
 */
function normalizeServerRouteRule (rule: NitroRouteConfig): Record<string, any> {
  const normalized: Record<string, any> = { ...rule }
  if (normalized.swr === false) {
    normalized.cache = normalized.cache ? { ...normalized.cache, swr: false } : false
  } else if (normalized.swr !== undefined && normalized.cache === undefined) {
    normalized.cache = { swr: true, ...typeof normalized.swr === 'number' ? { maxAge: normalized.swr } : {} }
  }
  return expandAppMiddleware(normalized)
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
