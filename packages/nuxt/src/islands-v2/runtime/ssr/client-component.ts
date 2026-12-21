import type { Component, ComponentInternalInstance, VNode } from 'vue'
import { createCommentVNode, createVNode, defineComponent, popScopeId, pushScopeId } from 'vue'
import { ssrRenderComponent, ssrRenderVNode } from 'vue/server-renderer'
import { isPromise } from '@vue/shared'
import { chunkPaths } from '#islands-v2-manifest'
import { type IslandComponentMarker, type IslandSlotCallMarker, type MarkerSet, RESERVED_SLOT_NAMES, encodeMarker, writeComponentMarkerEnd, writeMarker } from '../utils/markers'
import { slotCallKey } from '../utils/slot-call-key'
import { renderDiagnostics } from '../../../app/diagnostics/render'
import type { SSRBuffer } from '#app/components/ssr-buffer'
import { markerProps, ssrContextOf, takeTransitionSlot } from './render-state'
import {
  type MaybePromise,
  type PushFn,
  type SSRSlot,
  type SSRSlots,
  chain,
  renderVNodesToBuffer,
  unroll,
  unrollRecord,
} from './buffer'

/**
 * What the islands compiler passes in place of a `v-load-client` component and its props.
 */
interface ClientBoundaryProps {
  /**
   * Component to render on the server. The client loads its chunk and hydrates it.
   */
  is: Component | string
  /**
   * Props of that component. The marker keeps only the ones that serialize to JSON.
   */
  props?: Record<string, any> | null
  /**
   * Value of the `v-load-client` binding.
   *
   * @remarks `false` renders the component inline without markers
   */
  enabled?: boolean
  /**
   * Chunk the client loads the component from. Without one, the component renders inline without markers.
   */
  chunk?: string
  /**
   * Export of the chunk that holds the component.
   *
   * @default 'default'
   */
  exportName?: string
  /**
   * Makes the client mount the chunk's component over the server HTML instead of hydrating it.
   * Used when `is` comes from `Foo.server.vue` and the chunk from `Foo.client.vue`.
   */
  mount?: boolean
  /**
   * Also renders the slots the component did not render on the server, so the client gets them.
   * Set by the `.slots` modifier of `v-load-client`.
   */
  allSlots?: boolean
}

type ClientRenderOptions = Omit<ClientBoundaryProps, 'is' | 'props'>

interface CapturedSlotCalls {
  /**
   * Names of the slots the component called.
   */
  rendered: Set<string>
  /**
   * Calls that write slot call comments, by the data of their opening comment.
   */
  calls: Map<string, IslandSlotCallMarker>
  /**
   * HTML of the slots rendered alone in a `<Transition>`, which have no slot call comments.
   */
  captured: Record<string, SSRBuffer>
}

// VNodes of the `v-load-client` components rendered with markers.
// Teleports inside get no marker, as the client renders those components and their teleports itself.
const CLIENT_VNODES = new WeakSet<VNode>()
const UNSCANNED_WARNED = new WeakSet<Component>()

/**
 * Render a `v-load-client` component. During an island render, wrap it in a component marker.
 * Compiled SSR code calls it in place of `ssrRenderComponent`, with `options` after `parent`.
 * Outside an island render it behaves like Vue's `ssrRenderComponent`.
 */
export function ssrRenderClientComponent (
  is: Component | string,
  props: Record<string, any> | null | undefined,
  slots: SSRSlots | null | undefined,
  parent: ComponentInternalInstance,
  { enabled, chunk, exportName = 'default', mount, allSlots }: ClientRenderOptions = {},
  slotScopeId?: string,
): SSRBuffer | Promise<SSRBuffer> {
  if (typeof is === 'string') {
    const buffer: SSRBuffer = []
    ssrRenderVNode(item => buffer.push(item), createVNode(is, props, slots), parent, slotScopeId)
    return buffer
  }

  const islands = enabled === false ? undefined : ssrContextOf(parent)?.islands
  if (islands && chunk === undefined && import.meta.dev) { warnUnscanned(is) }
  if (!islands || chunk === undefined) {
    return ssrRenderComponent(
      is,
      props,
      slots as Parameters<typeof ssrRenderComponent>[2],
      parent,
      slotScopeId,
    ) as SSRBuffer | Promise<SSRBuffer>
  }
  // `chunkPaths` is empty unless the app serves remote islands
  if (Object.hasOwn(chunkPaths, chunk)) { islands.chunks[chunk] = chunkPaths[chunk]! }
  const markers = islands.markers

  const rendered = new Set<string>()
  const calls = new Map<string, IslandSlotCallMarker>()
  // No prototype, so a slot named like an `Object.prototype` key is still captured.
  const captured: Record<string, SSRBuffer> = Object.create(null)
  // Built by hand, unlike in `ssrRenderComponent`, so the vnode can be recorded in `CLIENT_VNODES`.
  const vnode = createVNode(is, props, captureSlots(slots, { rendered, calls, captured }, markers, parent))
  CLIENT_VNODES.add(vnode)
  const buffer: SSRBuffer = []
  ssrRenderVNode(item => buffer.push(item), vnode, parent, slotScopeId)

  return chain(unroll(buffer), html =>
    // Slots the component did not render could hold content it hides, so they are sent only on request.
    chain(allSlots ? captureUnrenderedSlots(slots, rendered, vnode.component ?? parent, is) : undefined, unrendered =>
      chain(unrollRecord(captured), (inTransition): SSRBuffer => {
        const slotHtml = inTransition || unrendered ? { ...unrendered, ...inTransition } : undefined
        // Vue gives a vnode the scope id of the template it is created in, which a slot parent does not have.
        const scopeIds = [vnode.scopeId, ...(slotScopeId ? slotScopeId.trim().split(/\s+/) : [])].filter(Boolean).join(' ')
        const emptyCalls = emptySlotCalls(html, calls, markers)
        const tuple: IslandComponentMarker = [markerProps(props), chunk, exportName]
        if (slotHtml || mount || scopeIds || emptyCalls) { tuple.push(slotHtml ?? {}) }
        if (mount || scopeIds || emptyCalls) { tuple.push(mount ? 1 : 0) }
        if (scopeIds || emptyCalls) { tuple.push(scopeIds || null) }
        if (emptyCalls) { tuple.push(emptyCalls) }
        return [
          writeMarker(markers, 'component', tuple),
          // Fragment anchors let the client hydrate this HTML as one fragment and later replace it.
          mount ? `<!--[-->${html}<!--]-->` : html,
          writeComponentMarkerEnd(markers),
        ]
      }),
    ),
  )
}

export const IslandClientBoundary = /* @__PURE__ */ defineComponent({
  name: 'IslandClientBoundary',
  props: ['is', 'props', 'enabled', 'chunk', 'exportName', 'mount', 'allSlots'],
  ssrRender (
    _ctx: unknown,
    push: PushFn,
    instance: ComponentInternalInstance,
    attrs: Record<string, unknown> | undefined,
  ) {
    const { is, props, enabled, chunk, exportName, mount, allSlots } = instance.props as unknown as ClientBoundaryProps
    // `attrs` only holds scope ids. This vnode's own goes on the child's root.
    // Slot scope ids are the others, and Vue applies them to the whole subtree.
    const rootScopeId = instance.vnode.scopeId
    const slotScopeIds = Object.keys(attrs ?? {}).filter(id => id !== rootScopeId).join(' ')
    if (rootScopeId) { pushScopeId(rootScopeId) }
    try {
      push(
        ssrRenderClientComponent(
          is,
          props,
          instance.slots as SSRSlots,
          instance,
          { enabled, chunk, exportName, mount, allSlots },
          slotScopeIds || undefined,
        ),
      )
    } finally {
      if (rootScopeId) { popScopeId() }
    }
  },
})

export function insideClientComponent (owner: ComponentInternalInstance | null): boolean {
  for (let current = owner; current; current = current.parent) {
    if (CLIENT_VNODES.has(current.vnode)) { return true }
  }
  return false
}

function warnUnscanned (component: Component): void {
  if (UNSCANNED_WARNED.has(component)) { return }
  UNSCANNED_WARNED.add(component)
  renderDiagnostics.NUXT_E4030({ name: nameOf(component) })
}

function nameOf (component: Component): string {
  return (component as { __name?: string }).__name ?? (component as { name?: string }).name ?? 'anonymous component'
}

function captureUnrenderedSlots (
  slots: SSRSlots | null | undefined,
  rendered: Set<string>,
  parent: ComponentInternalInstance,
  component: Component,
): MaybePromise<Record<string, string> | undefined> {
  if (!slots) { return }
  let result: Record<string, string> | undefined
  let pending: Promise<void>[] | undefined
  for (const name of Object.keys(slots)) {
    const slot = slots[name]
    if (RESERVED_SLOT_NAMES.has(name) || rendered.has(name) || typeof slot !== 'function') { continue }
    let failure: unknown
    const skip = (error: unknown): void => {
      if (import.meta.dev) {
        renderDiagnostics.NUXT_E4031({ slot: name, name: nameOf(component), cause: error })
      }
    }
    const settle = (html: string): void => {
      if (failure === undefined) { (result ??= {})[name] = html } else { skip(failure) }
    }
    try {
      const html = renderSlotHtml(slot, errorTrap(parent, (error) => { failure ??= error }))
      if (isPromise(html)) { (pending ??= []).push(html.then(settle, skip)) } else { settle(html) }
    } catch (error) {
      skip(error)
    }
  }
  return pending ? Promise.all(pending).then(() => result) : result
}

function renderSlotHtml (slot: SSRSlot, parent: ComponentInternalInstance): MaybePromise<string> {
  return unroll(renderSlotToBuffer(slot, {}, parent, null))
}

function renderSlotToBuffer (slot: SSRSlot, props: Record<string, unknown>, parent: ComponentInternalInstance, scopeId: string | null): SSRBuffer {
  const buffer: SSRBuffer = []
  const result = slot(props, item => buffer.push(item), parent, scopeId)
  if (Array.isArray(result)) {
    for (const item of renderVNodesToBuffer(result, parent, scopeId)) { buffer.push(item) }
  }
  return buffer
}

function errorTrap (parent: ComponentInternalInstance, onError: (error: unknown) => void): ComponentInternalInstance {
  const trap: ComponentInternalInstance & { ec?: ((error: unknown) => boolean)[] } = Object.create(parent)
  trap.ec = [(error) => {
    onError(error)
    return false
  }]
  return trap
}

// Keys of the calls whose comments are not in the component's own HTML, by slot name.
// Vue drops a slot output holding only comments, and a render function may not render a slot it called.
function emptySlotCalls (html: string, calls: Map<string, IslandSlotCallMarker>, markers: MarkerSet): Record<string, string[]> | undefined {
  if (calls.size === 0) { return }
  const { nonce } = markers
  const present = new Set<string>()
  let depth = 0
  for (let at = html.indexOf(nonce); at !== -1; at = html.indexOf(nonce, at + nonce.length)) {
    const start = (prefix: string) => at + nonce.length - prefix.length
    const isAt = (prefix: string) => html.startsWith(`<!--${prefix}`, start(prefix) - 4)
    // The regions of nested components hold their own slot calls.
    if (isAt(markers.component)) {
      depth++
    } else if (isAt(markers.componentEnd)) {
      depth--
    } else if (depth === 0 && isAt(markers.slotCall)) {
      present.add(html.slice(start(markers.slotCall), html.indexOf('-->', at)))
    }
  }
  let empty: Record<string, string[]> | undefined
  for (const [open, [name, key]] of calls) {
    if (!present.has(open)) { ((empty ??= Object.create(null) as Record<string, string[]>)[name] ??= []).push(key) }
  }
  return empty
}

// Each call of a captured slot is wrapped in slot call comments, read back by the client.
// Example: `<!--i:v:NONCE["item","1x2y3z"]--><b>A</b><!--/i:v:NONCE-->`.
function captureSlots (
  slots: SSRSlots | null | undefined,
  { rendered, calls, captured }: CapturedSlotCalls,
  markers: MarkerSet,
  boundary: ComponentInternalInstance,
): SSRSlots | null {
  if (!slots) { return null }
  const names = Object.keys(slots)
  if (names.length === 0) { return null }
  const wrapped: SSRSlots = {}
  for (const name of names) {
    const slot = slots[name]!
    // The client would reject the whole marker over such a name, so the slot renders uncaptured.
    if (RESERVED_SLOT_NAMES.has(name)) {
      wrapped[name] = slot
      continue
    }
    const capture = (...args: Parameters<SSRSlot>) => {
      const [slotProps, push, parent = boundary, scopeId = null] = args
      rendered.add(name)
      // The client `<Transition>` renders one element, so the comments would not hydrate.
      // The client gets the HTML of the first such call from the marker instead.
      if (push && takeTransitionSlot(capture)) {
        const buffer = renderSlotToBuffer(slot, slotProps, parent, scopeId)
        if (!(name in captured)) { captured[name] = buffer }
        for (const item of buffer) { push(item) }
        return
      }
      const call: IslandSlotCallMarker = [name, slotCallKey(slotProps)]
      const open = markers.slotCall + encodeMarker(call)
      calls.set(open, call)
      // Render functions call slots without `push` and get vnodes back.
      if (!push) {
        const result = slot(slotProps, undefined, parent, scopeId)
        const vnodes = Array.isArray(result) ? result : result == null ? [] : [result]
        return [createCommentVNode(open), ...vnodes, createCommentVNode(markers.slotCallEnd)]
      }
      const buffer = renderSlotToBuffer(slot, slotProps, parent, scopeId)
      push(`<!--${open}-->`)
      for (const item of buffer) { push(item) }
      push(`<!--${markers.slotCallEnd}-->`)
    }
    wrapped[name] = capture
  }
  return Object.assign(wrapped, {
    // Compiled slot objects carry `_: 1` so Vue hands them to the child untouched.
    _: 1,
  })
}
