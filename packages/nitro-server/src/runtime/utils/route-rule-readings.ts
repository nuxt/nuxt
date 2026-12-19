// registered symbols, as the renderer and Nitro's plugins may each load their own copy of this module
const kReadingRouteRules = Symbol.for('nuxt.readingRouteRules')
const kServedRouteRules = Symbol.for('nuxt.servedRouteRules')

type RouteRules = Record<string, any>

type ServedRouteRules = (method: string, path: string) => RouteRules

/** Record the rules for a request whose path h3 also matches rules for when read another way. */
export function setReadingRouteRules (context: object, rules: RouteRules): void {
  (context as Record<symbol, unknown>)[kReadingRouteRules] = rules
}

/** The rules recorded with {@link setReadingRouteRules} for the request, if any. */
export function getReadingRouteRules (context: object | undefined): RouteRules | undefined {
  return (context as Record<symbol, RouteRules | undefined> | undefined)?.[kReadingRouteRules]
}

/** Record on the Nitro app how to match the rules for a path as written, without its other readings. */
export function setServedRouteRules (nitroApp: object, match: ServedRouteRules): void {
  (nitroApp as Record<symbol, unknown>)[kServedRouteRules] = match
}

/** The rules for a path as written, if {@link setServedRouteRules} recorded how to match them. */
export function getServedRouteRules (nitroApp: object | undefined, method: string, path: string): RouteRules | undefined {
  return (nitroApp as Record<symbol, ServedRouteRules | undefined> | undefined)?.[kServedRouteRules]?.(method, path)
}
