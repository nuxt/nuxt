import { camelize } from 'vue'
import type { Component } from 'vue'

export type UnsafeIslandPropKey = 'template'
export type ReservedRootIslandPropKey = 'as'

interface PropsOptions {
  props?: string[] | Record<string, unknown>
  extends?: PropsOptions
  mixins?: PropsOptions[]
  __vccOpts?: PropsOptions
}

/**
 * Find a `template` key anywhere in island props. With the Vue runtime compiler bundled, a
 * `template` string reaching component resolution would be compiled and executed. (`render`
 * is not checked: props arrive as JSON, so it can only be an inert string, never a function.)
 *
 * @internal
 */
export function findUnsafeIslandPropKey (value: unknown): UnsafeIslandPropKey | undefined {
  const pending = [value]
  const seen = new Set<object>()

  while (pending.length) {
    const current = pending.pop()
    if (!current || typeof current !== 'object' || seen.has(current)) {
      continue
    }
    seen.add(current)

    for (const key of Object.keys(current)) {
      if (key === 'template') {
        return key
      }
      pending.push((current as Record<string, unknown>)[key])
    }
  }
}

/**
 * Find a request-supplied `as` prop that the island does not declare. An undeclared prop falls
 * through as an attribute onto the island's root, so on a polymorphic root (e.g. `reka-ui` /
 * `@nuxt/ui`) it drives dynamic component resolution unbidden. A declared `as` is the island's
 * own API and is left alone, as is any island that opts out of attribute inheritance. Only the
 * top level is checked; props the author forwards into `<component :is>` are their responsibility.
 *
 * @internal
 */
export function findReservedRootIslandPropKey (value: unknown, component: Component): ReservedRootIslandPropKey | undefined {
  if (!value || typeof value !== 'object' || Array.isArray(value) || !Object.hasOwn(value, 'as')) {
    return
  }
  const options = component as { props?: string[] | Record<string, unknown>, inheritAttrs?: boolean }
  if (options.inheritAttrs === false || declaresProp(options.props, 'as')) {
    return
  }
  return 'as'
}

/**
 * Keep only the request props an island declares, so that the caller of an islands v2 request
 * cannot add attributes (`id`, `onclick`, `innerHTML`, ...) to the island's root element.
 *
 * @internal
 */
export function pickDeclaredIslandProps (props: Record<string, any> | undefined, component: Component): Record<string, any> {
  if (!props) {
    return {}
  }
  const names = collectDeclaredPropNames(component as PropsOptions, new Set())
  const out: Record<string, any> = {}
  for (const key of Object.keys(props)) {
    if (names.has(camelize(key))) {
      out[key] = props[key]
    }
  }
  return out
}

// Vue merges the props declared through `extends` and `mixins`,
// and class components keep theirs on `__vccOpts`.
function collectDeclaredPropNames (component: PropsOptions | undefined, names: Set<string>): Set<string> {
  const options = component?.__vccOpts ?? component
  if (!options) {
    return names
  }
  for (const name of Array.isArray(options.props) ? options.props : Object.keys(options.props ?? {})) {
    names.add(camelize(name))
  }
  collectDeclaredPropNames(options.extends, names)
  for (const mixin of options.mixins ?? []) {
    collectDeclaredPropNames(mixin, names)
  }
  return names
}

function declaresProp (props: string[] | Record<string, unknown> | undefined, name: string): boolean {
  if (!props) {
    return false
  }
  return Array.isArray(props) ? props.includes(name) : Object.hasOwn(props, name)
}
