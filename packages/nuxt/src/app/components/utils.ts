import { Transition, createStaticVNode, getCurrentInstance, h, onMounted } from 'vue'
import type { ComponentInternalInstance, ComponentOptions, RendererNode, TransitionProps, VNode } from 'vue'
import { defu } from 'defu'
import type { RouteLocationNormalized } from 'vue-router'
import { renderDiagnostics } from '../diagnostics/render'
import { toArray } from '../utils'
import type { NuxtApp } from '../nuxt'
import { START_LOCATION } from '#build/pages'
import { rawVaporSlotKey } from '#build/nuxt.config.mjs'
import { VUE_SCOPE_ID_RE } from './island-shared'

// Start of an island's root opening tag, such as `<div`, where the parent's scope id is appended.
const ISLAND_SCOPE_ID_RE = /^<[a-z][\w:-]*/i

/**
 * Add the parent's scope id to an island's root tag, reporting an invalid one in dev.
 * A root comment, such as a fragment or a marker, is left untouched as it has no tag.
 */
export function withIslandScopeId (html: string, scopeId: string | null | undefined): string {
  if (!scopeId) { return html }
  if (!VUE_SCOPE_ID_RE.test(scopeId)) {
    if (import.meta.dev) {
      renderDiagnostics.NUXT_E4019({ scopeId })
    }
    return html
  }
  if (!html.startsWith('<') || html.startsWith('<!--')) { return html }
  return html.replace(ISLAND_SCOPE_ID_RE, full => full + ' ' + scopeId)
}

/**
 * Remove a parent's scope id from an island's root opening tag before caching the HTML across instances.
 */
const HTML_ATTR_RE = /(\s+)([^\s=/>]+)(?:\s*=\s*(?:"[^"]*"|'[^']*'|[^\s>]+))?/g

export function stripIslandScopeId (html: string, scopeId: string | null | undefined): string {
  if (!scopeId || !VUE_SCOPE_ID_RE.test(scopeId) || !html.startsWith('<') || html.startsWith('<!--')) {
    return html
  }
  const tagEnd = openTagEnd(html)
  if (tagEnd === -1) { return html }
  const openTag = html.slice(0, tagEnd + 1)
  const stripped = openTag.replace(HTML_ATTR_RE, (attribute, _space, name: string) => name === scopeId ? '' : attribute)
  return stripped === openTag ? html : stripped + html.slice(tagEnd + 1)
}

// The `>` closing the opening tag, skipping any inside a quoted attribute value.
function openTagEnd (html: string): number {
  let quote: string | undefined
  for (let i = 1; i < html.length; i++) {
    const char = html[i]
    if (quote) {
      if (char === quote) { quote = undefined }
    } else if (char === '"' || char === '\'') {
      quote = char
    } else if (char === '>') {
      return i
    }
  }
  return -1
}

/**
 * Internal utility
 * @private
 */
export const _wrapInTransition = (props: any, children: any): { default: () => VNode | undefined } => {
  return { default: () => import.meta.client && props ? h(Transition, props === true ? {} : props, children) : children.default?.() }
}

function getRouteKey (route: RouteLocationNormalized) {
  const key = route.meta.key ?? route.path
  return typeof key === 'function' ? key(route) : key
}

/**
 * Utility used within router guards
 * return true if the route has been changed with a page change during navigation
 */
export function isChangingPage (to: RouteLocationNormalized, from: RouteLocationNormalized): boolean {
  if (to === from || from === START_LOCATION) { return false }

  // If route keys are different then it will result in a rerender
  if (getRouteKey(to) !== getRouteKey(from)) { return true }

  return !to.matched.every((comp, index) =>
    comp.components && comp.components.default === from.matched[index]?.components?.default,
  )
}

/**
 * Detect a vapor slot function passed into a vdom component via interop.
 *
 * Vapor slots carry Vue's `rawVaporSlotKey` on the slot function itself, so
 * they can be recognised without invoking the slot. Calling a vapor slot to
 * inspect the shape of its returned VNodes is not a safe dry run (its content is
 * not expressed as a VNode tree), so callers use this to skip VNode-shape
 * heuristics rather than silently make a wrong decision.
 */
export function isVaporSlot (slot: ((...args: any[]) => any) | undefined | null): boolean {
  return !!rawVaporSlotKey && !!slot && !!(slot as any)[rawVaporSlotKey]
}

/**
 * Wrap a vapor component, whose setup and render return DOM nodes, in a vdom component that renders
 * vnodes. A template ref on the wrapper resolves to what the vapor component exposes.
 */
export function wrapVaporComponent (component: ComponentOptions): ComponentOptions {
  return {
    name: component.name || component.__name,
    inheritAttrs: false,
    setup (_props, { attrs, slots, expose }) {
      const instance = getCurrentInstance()!
      const exposed = (target: object) => instance.subTree?.component?.exposed ?? target
      expose(new Proxy({}, {
        get: (target, key) => Reflect.get(exposed(target), key),
        has: (target, key) => Reflect.has(exposed(target), key),
        set: (target, key, value) => Reflect.set(exposed(target), key, value),
      }))
      // replace a placeholder before the parent is mounted, so it can use the template ref in `onMounted`
      onMounted(() => {
        if (!instance.subTree.component) { instance.update() }
      })
      return () => h(component, attrs, slots)
    },
  }
}

const VALID_TAG_RE = /^[a-z][a-z0-9-]*$/i
/** Return `tag` if it is a safe HTML tag name, otherwise `fallback`. */
export function sanitizeTag (tag: string | undefined, fallback: string): string {
  return tag && VALID_TAG_RE.test(tag) ? tag : fallback
}

type UseIdScope = [prefix: string, id: number, asyncBoundary: number]

/**
 * Give a component its own `useId()` scope, as Vue does for a component with async setup, so the
 * ids generated by its descendants do not affect those of its siblings. Returns the scope prefix,
 * which can be passed to `resetIdScope` to render a different subtree with the same ids.
 * @private
 */
export function createIdScope (vm: ComponentInternalInstance): string {
  const instance = vm as ComponentInternalInstance & { ids: UseIdScope }
  const prefix = instance.ids[0] + instance.ids[2]++ + '-'
  instance.ids = [prefix, 0, 0]
  return prefix
}

/** @private */
export function resetIdScope (vm: ComponentInternalInstance, prefix: string): void {
  (vm as ComponentInternalInstance & { ids: UseIdScope }).ids = [prefix, 0, 0]
}

/**
 * Retrieve the HTML content from an element
 * Handles `<!--[-->` Fragment elements
 * @param element the element to retrieve the HTML
 * @returns {string[]|undefined} An array of string which represent the content of each element. Use `.join('')` to retrieve a component vnode.el HTML
 */
export function getFragmentHTML (element: RendererNode | null): string[] | undefined {
  if (element) {
    if (element.nodeName === '#comment' && element.nodeValue === '[') {
      return getFragmentChildren(element)
    }
    return [element.outerHTML]
  }
}

function getFragmentChildren (element: RendererNode | null, blocks: string[] = []) {
  let current = element
  while (current?.nodeName && !isEndFragment(current)) {
    if (!isStartFragment(current)) {
      blocks.push(current.outerHTML)
    }
    current = current.nextSibling
  }
  return blocks
}

/**
 * Return a static vnode from an element
 * Default to a div if the element is not found
 * @param el renderer node retrieved from the component internal instance
 */
export function elToStaticVNode (el: RendererNode | null): VNode {
  const fragment = getFragmentHTML(el)
  if (fragment) {
    return createStaticVNode(fragment.join(''), fragment.length)
  }
  return h('div')
}

function isStartFragment (element: RendererNode): boolean {
  return element.nodeName === '#comment' && element.nodeValue === '['
}

function isEndFragment (element: RendererNode): boolean {
  return element.nodeName === '#comment' && element.nodeValue === ']'
}

/**
 * Internal utility
 * @private
 */
export function _mergeTransitionProps (routeProps: TransitionProps[]): TransitionProps {
  const _props: TransitionProps[] = []
  for (const prop of routeProps) {
    if (!prop) { continue }
    _props.push({
      ...prop,
      onAfterLeave: prop.onAfterLeave ? toArray(prop.onAfterLeave) : undefined,
      onBeforeLeave: prop.onBeforeLeave ? toArray(prop.onBeforeLeave) : undefined,
    })
  }
  return defu(..._props as [TransitionProps, TransitionProps])
}

export function _startTransition (nuxtApp: NuxtApp): void {
  nuxtApp['~transitionPromise'] ||= new Promise((resolve) => {
    nuxtApp['~transitionFinish'] = resolve
  })
}

export function _finishTransition (nuxtApp: NuxtApp): void {
  nuxtApp['~transitionFinish']?.()
  delete nuxtApp['~transitionFinish']
  delete nuxtApp['~transitionPromise']
}
