import type { Component, ComponentInternalInstance, VNode } from 'vue'
import { Comment, Fragment, cloneVNode, createCommentVNode, createVNode, defineComponent, getCurrentInstance, isVNode, popScopeId, pushScopeId } from 'vue'
import { ssrRenderComponent, ssrRenderVNode } from 'vue/server-renderer'
import { isPromise } from '@vue/shared'
import { chunkPaths } from '#islands-v2-manifest'
import { type IslandComponentMarker, type IslandSlotCallMarker, type MarkerSet, RESERVED_SLOT_NAMES, encodeMarker, writeComponentMarkerEnd, writeMarker } from '../utils/markers'
import { slotCallKey } from '../utils/slot-call-key'
import { renderDiagnostics } from '../../../app/diagnostics/render'
import { type SSRBuffer, captureTeleports } from '#app/components/ssr-buffer'
import { markerProps, ssrContextOf, takeTransitionSlot } from './render-state'
import {
  type MaybePromise,
  type PushFn,
  type SSRSlot,
  type SSRSlots,
  chain,
  renderVNodesToBuffer,
  unroll,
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

interface CapturedSlotCall {
  marker: IslandSlotCallMarker
  /**
   * Content a compiled template rendered.
   */
  buffer?: SSRBuffer
  /**
   * What render functions got, for each call with the same key.
   */
  results: TrackedVNode[][]
}

interface TrackedVNode {
  source: unknown
  /**
   * Copy the component gets in place of `source`.
   */
  tracked: unknown
  /**
   * The copy Vue rendered, if any.
   */
  rendered?: VNode
  /**
   * Children of a fragment, which the component may render without the fragment.
   */
  children: TrackedVNode[]
}

type InternalVNode = VNode & { ctx: ComponentInternalInstance | null, ssContent: VNode | null }

/**
 * Slot calls of a component, by the data of their opening comment.
 */
type CapturedSlotCalls = Map<string, CapturedSlotCall>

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

  let islands = enabled === false ? undefined : ssrContextOf(parent)?.islands
  // The client component whose template holds this one renders it itself, so it gets no marker.
  if (islands && insideClientComponent(parent.type === IslandClientBoundary ? ownerOf(parent) : getCurrentInstance())) { islands = undefined }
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

  const calls: CapturedSlotCalls = new Map()
  // Built by hand, unlike in `ssrRenderComponent`, so the vnode can be recorded in `CLIENT_VNODES`.
  const vnode = createVNode(is, props, captureSlots(slots, calls, markers, parent))
  CLIENT_VNODES.add(vnode)
  const buffer: SSRBuffer = []
  // An async component in a teleport can call a slot after the component's own HTML is done.
  const teleported = captureTeleports(parent, () => ssrRenderVNode(item => buffer.push(item), vnode, parent, slotScopeId)).buffer

  return chain(unroll(buffer), html => chain(unroll(teleported), () => {
    const inline = inlineSlotCalls(html, markers)
    const rendered = new Set<string>()
    for (const [open, { marker, buffer, results }] of calls) {
      if (inline.has(open) || buffer || results.flat().some(isRendered)) { rendered.add(marker[0]) }
    }
    // Slots the component did not render could hold content it hides, so they are sent only on request.
    return chain(allSlots ? captureUnrenderedSlots(slots, rendered, vnode.component ?? parent, is) : undefined, slotHtml =>
      chain(renderOutOfLineCalls(calls, inline, slotHtml, vnode.component ?? parent), (outOfLineCalls): SSRBuffer => {
        // Vue gives a vnode the scope id of the template it is created in, which a slot parent does not have.
        const scopeIds = [vnode.scopeId, ...(slotScopeId ? slotScopeId.trim().split(/\s+/) : [])].filter(Boolean).join(' ')
        const tuple: IslandComponentMarker = [markerProps(props), chunk, exportName]
        if (slotHtml || mount || scopeIds || outOfLineCalls) { tuple.push(slotHtml ?? {}) }
        if (mount || scopeIds || outOfLineCalls) { tuple.push(mount ? 1 : 0) }
        if (scopeIds || outOfLineCalls) { tuple.push(scopeIds || null) }
        if (outOfLineCalls) { tuple.push(outOfLineCalls) }
        return [
          writeMarker(markers, 'component', tuple),
          // Fragment anchors let the client hydrate this HTML as one fragment and later replace it.
          mount ? `<!--[-->${html}<!--]-->` : html,
          writeComponentMarkerEnd(markers),
        ]
      }),
    )
  }))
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

/**
 * Tell whether a client component renders the template of `owner` itself on the client.
 * A component in slot content belongs to the template that wrote the slot, not to its parent.
 */
export function insideClientComponent (owner: ComponentInternalInstance | null): boolean {
  for (let current = owner; current; current = ownerOf(current)) {
    if (CLIENT_VNODES.has(current.vnode)) { return true }
  }
  return false
}

// Component whose template holds the tag of `instance`, even in slot content.
function ownerOf (instance: ComponentInternalInstance): ComponentInternalInstance | null {
  return (instance.vnode as InternalVNode).ctx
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
    const settled = renderTrapped(
      onError => renderSlotToBuffer(slot, {}, errorTrap(parent, onError), null),
      (html) => { (result ??= {})[name] = html },
      (error) => {
        if (import.meta.dev) {
          renderDiagnostics.NUXT_E4031({ slot: name, name: nameOf(component), cause: error })
        }
      },
    )
    if (settled) { (pending ??= []).push(settled) }
  }
  return pending ? Promise.all(pending).then(() => result) : result
}

// Render HTML the page does not show, so an error in it never fails the island render.
function renderTrapped (
  render: (onError: (error: unknown) => void) => SSRBuffer,
  done: (html: string) => void,
  skip: (error: unknown) => void,
): Promise<void> | void {
  let failure: unknown
  const settle = (html: string): void => { if (failure === undefined) { done(html) } else { skip(failure) } }
  try {
    const html = unroll(render((error) => { failure ??= error }))
    if (isPromise(html)) { return html.then(settle, skip) }
    settle(html)
  } catch (error) {
    skip(error)
  }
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

// Opening comments of the slot calls the component's own HTML holds with their closing comment.
function inlineSlotCalls (html: string, markers: MarkerSet): Set<string> {
  const { nonce } = markers
  const inline = new Set<string>()
  const opened: string[] = []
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
      opened.push(html.slice(start(markers.slotCall), html.indexOf('-->', at)))
    } else if (depth === 0 && opened.length > 0 && isAt(markers.slotCallEnd)) {
      inline.add(opened.pop()!)
    }
  }
  return inline
}

// HTML of the calls that are not inline, by slot name and key.
// Example: a slot in an enabled `<Teleport>` or a `<Transition>`, or one whose output is only comments.
function renderOutOfLineCalls (
  calls: CapturedSlotCalls,
  inline: Set<string>,
  slotHtml: Record<string, string> | undefined,
  parent: ComponentInternalInstance,
): MaybePromise<Record<string, Record<string, string>> | undefined> {
  let result: Record<string, Record<string, string>> | undefined
  let pending: Promise<void>[] | undefined
  for (const [open, { marker: [name, key], buffer, results }] of calls) {
    // `slotHtml` holds the slots `.slots` asks for although the component did not render them.
    if (inline.has(open) || (slotHtml && Object.hasOwn(slotHtml, name))) { continue }
    // No prototype, so a slot named like an `Object.prototype` key is still captured.
    const byKey = (result ??= Object.create(null) as Record<string, Record<string, string>>)[name] ??= {}
    // Content the component got but did not render may be hidden on purpose, so it is sent as empty.
    const render = (onError: (error: unknown) => void) => buffer ?? (results.flat().some(isRendered) ? renderResults(results, parent, onError) : [])
    const settled = renderTrapped(render, (callHtml) => { byKey[key] = callHtml }, () => {})
    if (settled) { (pending ??= []).push(settled) }
  }
  return pending ? Promise.all(pending).then(() => result) : result
}

// Vue reads `getSSRProps` of a vnode's directives when it renders the vnode, whatever its type.
// The directive stays on the copies `<Transition>` makes, and adds no attribute.
function trackVNode (source: unknown): TrackedVNode {
  if (!isVNode(source)) { return { source, tracked: source, children: [] } }
  const tracked = cloneVNode(source)
  const entry: TrackedVNode = { source, tracked, children: [] }
  const dir = {
    getSSRProps: (_: unknown, current: VNode) => {
      entry.rendered = current
      // Vue warns about a directive left on a component without an element root.
      const dirs = current.dirs!.filter(binding => binding.dir !== dir)
      current.dirs = dirs.length > 0 ? dirs : null
    },
  }
  tracked.dirs = [...tracked.dirs ?? [], { dir } as unknown as NonNullable<VNode['dirs']>[number]]
  // `<Transition>` renders the children of a fragment without the fragment.
  if (tracked.type === Fragment && Array.isArray(tracked.children)) {
    entry.children = tracked.children.map(trackVNode)
    tracked.children = entry.children.map(child => child.tracked) as VNode[]
  }
  return entry
}

function isRendered (entry: TrackedVNode): boolean {
  return !!entry.rendered || entry.children.some(isRendered)
}

// Render what calls with the same key rendered, each vnode at its position in the slot.
// Example: `<template></template><b>two</b>` when only the second vnode of the slot was rendered.
function renderResults (results: TrackedVNode[][], parent: ComponentInternalInstance, onError: (error: unknown) => void): SSRBuffer {
  const buffer: SSRBuffer = []
  const length = Math.max(...results.map(result => result.length))
  for (let index = 0; index < length; index++) {
    const entries = results.map(result => result[index]).filter(entry => entry !== undefined)
    const entry = entries.find(entry => entry.rendered) ?? entries.find(isRendered)
    if (entry?.rendered) {
      // The copy the component rendered, with any props or children it changed, such as ones it withholds.
      buffer.push(renderVNodesToBuffer([cloneVNode(entry.rendered)], errorTrap(renderedParent(entry.rendered) ?? parent, onError), null))
    } else if (entry) {
      buffer.push('<!--[-->', renderResults(entries.map(entry => entry.children), parent, onError), '<!--]-->')
    } else {
      const { source } = entries[0]!
      buffer.push(isVNode(source) && source.type === Comment ? '<!---->' : '<template></template>')
    }
  }
  return buffer
}

// Parent the first component in the vnode rendered with.
// Without a component, the parent does not change the HTML.
function renderedParent (node: unknown): ComponentInternalInstance | undefined {
  if (Array.isArray(node)) {
    for (const child of node) {
      const parent = renderedParent(child)
      if (parent) { return parent }
    }
    return
  }
  if (!isVNode(node)) { return }
  return node.component?.parent ?? renderedParent((node as InternalVNode).ssContent ?? node.children)
}

// Each call of a captured slot is wrapped in slot call comments, read back by the client.
// Example: `<!--i:v:NONCE["item","1x2y3z"]--><b>A</b><!--/i:v:NONCE-->`.
function captureSlots (
  slots: SSRSlots | null | undefined,
  calls: CapturedSlotCalls,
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
      const marker: IslandSlotCallMarker = [name, slotCallKey(slotProps)]
      const open = markers.slotCall + encodeMarker(marker)
      let call = calls.get(open)
      if (!call) { calls.set(open, call = { marker, results: [] }) }
      // Render functions call slots without `push` and get vnodes back.
      if (!push) {
        const result = slot(slotProps, undefined, parent, scopeId)
        const vnodes: unknown[] = Array.isArray(result) ? result : result == null ? [] : [result]
        const entries = vnodes.map(trackVNode)
        call.results.push(entries)
        return [createCommentVNode(open), ...entries.map(entry => entry.tracked as VNode), createCommentVNode(markers.slotCallEnd)]
      }
      // The client `<Transition>` renders one element, so the comments would not hydrate.
      const inTransition = takeTransitionSlot(capture)
      const buffer = renderSlotToBuffer(slot, slotProps, parent, scopeId)
      call.buffer ??= buffer
      if (!inTransition) { push(`<!--${open}-->`) }
      for (const item of buffer) { push(item) }
      if (!inTransition) { push(`<!--${markers.slotCallEnd}-->`) }
    }
    wrapped[name] = capture
  }
  return Object.assign(wrapped, {
    // Compiled slot objects carry `_: 1` so Vue hands them to the child untouched.
    _: 1,
  })
}
