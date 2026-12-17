import { KeepAlive, h } from 'vue'
import type { VNode } from 'vue'
import type { ComponentSlots } from 'vue-component-type-helpers'
import type { EXPERIMENTAL_RouteLocationNormalized, EXPERIMENTAL_RouteRecordNormalized, RouterView } from 'vue-router/experimental'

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
export const buildRecordPath = (record: EXPERIMENTAL_RouteRecordNormalized, route: EXPERIMENTAL_RouteLocationNormalized): string =>
  // only matchable records are rendered, and those always have a path matcher
  record.path!.build(route.params)

export const generateRouteKey = (routeProps: RouterViewSlotProps, override?: string | ((route: EXPERIMENTAL_RouteLocationNormalized) => string)): string | false | undefined => {
  const matchedRoute = routeProps.route.matched.find(m => m.components?.default === routeProps.Component.type)
  const source = override ?? matchedRoute?.meta.key ?? (matchedRoute && buildRecordPath(matchedRoute, routeProps.route))
  return typeof source === 'function' ? source(routeProps.route) : source
}

export const wrapInKeepAlive = (props: any, children: any): { default: () => VNode } => {
  return { default: () => import.meta.client && props ? h(KeepAlive, props === true ? {} : props, children) : children }
}
