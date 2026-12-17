import { KeepAlive, h } from 'vue'
import type { VNode } from 'vue'
import type { ComponentSlots } from 'vue-component-type-helpers'
import type { RouteLocationMatched, RouteLocationNormalizedLoaded, RouterView } from 'vue-router'
import type { MatcherPatternPath } from 'vue-router/experimental'

type RouterViewSlot = NonNullable<ComponentSlots<typeof RouterView>['default']>
export type RouterViewSlotProps = Parameters<RouterViewSlot>[0]

type SerializablePrimitive = string | number | boolean | null | undefined

export type MaybeArray<T> = T | T[]

/** JSON-serializable value (non-recursive definition to avoid excessive type depth) */
export type SerializableValue = MaybeArray<SerializablePrimitive | Record<string, SerializablePrimitive>>

/** Constrains T to only contain serializable properties. Non-serializable properties become `never`. */
// eslint-disable-next-line @typescript-eslint/no-unsafe-function-type
export type MakeSerializableObject<T> = T extends Function | symbol
  ? never
  : {
      [K in keyof T]: T[K] extends SerializableValue
        ? T[K]
        : never
    }

/** The path of a matched record for the params of `route`. The router stores a matcher as `path`. */
export const buildRecordPath = (record: RouteLocationMatched, route: RouteLocationNormalizedLoaded): string =>
  (record.path as unknown as MatcherPatternPath).build(route.params)

export const generateRouteKey = (routeProps: RouterViewSlotProps, override?: string | ((route: RouteLocationNormalizedLoaded) => string)): string | false | undefined => {
  const matchedRoute = routeProps.route.matched.find(m => m.components?.default === routeProps.Component.type)
  const source = override ?? matchedRoute?.meta.key ?? (matchedRoute && buildRecordPath(matchedRoute, routeProps.route))
  return typeof source === 'function' ? source(routeProps.route) : source
}

export const wrapInKeepAlive = (props: any, children: any): { default: () => VNode } => {
  return { default: () => import.meta.client && props ? h(KeepAlive, props === true ? {} : props, children) : children }
}
