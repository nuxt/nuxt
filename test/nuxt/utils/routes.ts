import { defineComponent, h } from 'vue'
import type { RouteRecordName, RouteRecordRaw } from 'vue-router'
import type { EXPERIMENTAL_ResolverDynamic, EXPERIMENTAL_Router } from 'vue-router/experimental'
import { useRouter } from '#app/composables/router'
import { addClassicRoutes } from '../../compile-routes'

/**
 * Stand-ins for `router.addRoute()` and friends, which the experimental router does not have.
 * They replace the routes of the dynamic resolver of the test app, see `test/setup-runtime.ts`.
 */

export const baseRoutes: RouteRecordRaw[] = [
  {
    name: 'catchall',
    path: '/:catchAll(.*)*',
    component: defineComponent({
      name: 'catchall',
      setup: () => () => h('div', 'catchall'),
    }),
  },
]

const registry: RouteRecordRaw[] = [...baseRoutes]

function apply () {
  const resolver = (useRouter() as unknown as EXPERIMENTAL_Router).options.resolver as unknown as EXPERIMENTAL_ResolverDynamic
  resolver.clearRoutes()
  addClassicRoutes(resolver, registry)
}

/** Adds a route, or a child route to the route named `parent`. Returns a function that removes it. */
export function addRoute (record: RouteRecordRaw): () => void
export function addRoute (parent: RouteRecordName, record: RouteRecordRaw): () => void
export function addRoute (parentOrRecord: RouteRecordName | RouteRecordRaw, child?: RouteRecordRaw) {
  const record = child ?? parentOrRecord as RouteRecordRaw
  if (child) {
    const parent = findRoute(registry, parentOrRecord as RouteRecordName)
    if (!parent) { throw new Error(`No route named ${String(parentOrRecord)}`) }
    parent.children = [...parent.children || [], record]
  } else {
    if (record.name) { removeRoute(record.name, false) }
    registry.push(record)
  }
  apply()
  return () => {
    remove(registry, r => r === record)
    apply()
  }
}

export function removeRoute (name: RouteRecordName, update = true) {
  remove(registry, r => r.name === name)
  if (update) { apply() }
}

export function hasRoute (name: RouteRecordName) {
  return !!findRoute(registry, name)
}

export function clearRoutes () {
  registry.length = 0
  apply()
}

/** Restores the routes the app starts with. */
export function resetRoutes () {
  registry.splice(0, registry.length, ...baseRoutes)
  apply()
}

function findRoute (routes: RouteRecordRaw[], name: RouteRecordName): RouteRecordRaw | undefined {
  for (const route of routes) {
    if (route.name === name) { return route }
    const child = route.children && findRoute(route.children, name)
    if (child) { return child }
  }
}

function remove (routes: RouteRecordRaw[], test: (r: RouteRecordRaw) => boolean) {
  for (let i = routes.length - 1; i >= 0; i--) {
    const route = routes[i]!
    if (test(route)) {
      routes.splice(i, 1)
    } else if (route.children) {
      remove(route.children, test)
    }
  }
}
