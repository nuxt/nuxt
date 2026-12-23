import { camelize } from 'vue'
import type { Component } from 'vue'

export type UnsafeIslandPropKey = 'template'
export type ReservedRootIslandPropKey = 'as' | 'hasOwnProperty'

const RESERVED_ROOT_ISLAND_PROP_KEYS: ReservedRootIslandPropKey[] = ['as', 'hasOwnProperty']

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
 * Find a request-supplied reserved prop that the island does not declare. An undeclared prop
 * falls through as an attribute onto the island's root:
 * - `as` on a polymorphic root (e.g. `reka-ui` / `@nuxt/ui`) drives dynamic component resolution.
 * - `hasOwnProperty` on a custom element (or `h('svg')`) root overwrites the method on Vue's process-wide
 *   SSR attribute name cache, so every later render with dynamic attributes throws.
 *
 * A `^`-prefixed key is matched too, since the SSR renderer strips that prefix from attribute
 * names. A declared prop is the island's own API and is left alone, as is an `as` sent to an
 * island that opts out of attribute inheritance. `hasOwnProperty` is rejected even then, since
 * such islands commonly forward `$attrs` to an inner element and the key has no legitimate use
 * as an attribute. Only the top level is checked; props the author forwards elsewhere are their
 * responsibility.
 *
 * @internal
 */
export function findReservedRootIslandPropKey (value: unknown, component: Component, globalMixins: readonly object[] = []): ReservedRootIslandPropKey | undefined {
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    return
  }
  const options = ((component as PropsOptions).__vccOpts ?? component) as { inheritAttrs?: boolean }
  const declared = collectIslandPropNames(component, globalMixins)
  for (const key of Object.keys(value)) {
    const attr = (key[0] === '^' ? key.slice(1) : key) as ReservedRootIslandPropKey
    if (!RESERVED_ROOT_ISLAND_PROP_KEYS.includes(attr) || declared.has(camelize(key))) {
      continue
    }
    if (attr === 'as' && options.inheritAttrs === false) {
      continue
    }
    return attr
  }
}

/**
 * Keep only the request props an island declares.
 * The caller of an islands v2 request then cannot add attributes such as `onclick` to the island's root.
 *
 * @internal
 */
export function pickDeclaredIslandProps (props: Record<string, any> | undefined, component: Component, globalMixins: readonly object[] = []): Record<string, any> {
  if (!props) {
    return {}
  }
  const names = collectIslandPropNames(component, globalMixins)
  const out: Record<string, any> = {}
  for (const key of Object.keys(props)) {
    if (names.has(camelize(key))) {
      out[key] = props[key]
    }
  }
  return out
}

function collectIslandPropNames (component: Component, globalMixins: readonly object[]): Set<string> {
  const names = collectDeclaredPropNames(component as PropsOptions, new Set())
  for (const mixin of globalMixins) {
    collectDeclaredPropNames(mixin as PropsOptions, names)
  }
  return names
}

// Vue merges the props declared through `extends` and `mixins`.
// Class components keep theirs on `__vccOpts`.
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
