import type { ComponentInternalInstance, VNode } from 'vue'
import { createVNode, defineComponent, getCurrentInstance, renderSlot, toRaw } from 'vue'
import { ssrRenderSlot as vueSsrRenderSlot, ssrRenderSlotInner as vueSsrRenderSlotInner } from 'vue/server-renderer'
import { type IslandSlotMarker, writeSlotMarker } from '../utils/markers'
import type { SSRBuffer } from '#app/components/ssr-buffer'
import { markerProps, renderTransitionSlot, ssrContextOf } from './render-state'
import { type PushFn, type SSRSlots, chain, renderVNodesToBuffer, slotScopeIdsOf, unroll } from './buffer'

/**
 * A compiled slot fallback. The islands compiler in `ssr-slot-fallback.ts` gives it a `push` parameter.
 * It can then render into a separate buffer.
 */
type SlotFallback = (push: PushFn) => void

/**
 * Render a slot like Vue's `ssrRenderSlot`.
 * Each `<slot>` of the island's root component becomes an empty placeholder for the page's content.
 * Other `<slot>`s render as with Vue. See `IslandSlotMarker`.
 */
export function ssrRenderSlot (
  slots: SSRSlots,
  slotName: string,
  slotProps: Record<string, unknown>,
  fallbackRenderFn: SlotFallback | null,
  push: PushFn,
  parentComponent: ComponentInternalInstance,
  slotScopeId?: string,
): void {
  if (!renderIslandPlaceholder(slots, slotName, slotProps, fallbackRenderFn, push, parentComponent, slotScopeId)) {
    vueSsrRenderSlot(slots as Parameters<typeof vueSsrRenderSlot>[0], slotName, slotProps, fallbackRenderFn && (() => fallbackRenderFn(push)), push, parentComponent, slotScopeId)
  }
}

/**
 * Render a slot like Vue's `ssrRenderSlotInner`, which renders a `<slot>` that is the only child of a `<Transition>`.
 * An island root `<slot>` becomes a placeholder as with `ssrRenderSlot`.
 */
export function ssrRenderSlotInner (
  slots: SSRSlots,
  slotName: string,
  slotProps: Record<string, unknown>,
  fallbackRenderFn: SlotFallback | null,
  push: PushFn,
  parentComponent: ComponentInternalInstance,
  slotScopeId?: string,
  transition?: boolean,
): void {
  if (!renderIslandPlaceholder(slots, slotName, slotProps, fallbackRenderFn, push, parentComponent, slotScopeId)) {
    const render = () => vueSsrRenderSlotInner(slots as Parameters<typeof vueSsrRenderSlotInner>[0], slotName, slotProps, fallbackRenderFn && (() => fallbackRenderFn(push)), push, parentComponent, slotScopeId, transition)
    if (transition) { renderTransitionSlot(slots[slotName], render) } else { render() }
  }
}

/**
 * Render a slot like Vue's `renderSlot`, for slot content rendered as vnodes.
 * An island root `<slot>` becomes a placeholder as with `ssrRenderSlot`.
 */
export function renderSlotVNode (...args: Parameters<typeof renderSlot>): VNode {
  const [slots, name, slotProps, fallback, noSlotted] = args
  const instance = getCurrentInstance()
  if (!instance || !isIslandRootSlots(slots, instance)) { return renderSlot(...args) }
  // The fallback is created here, where its vnodes get the owner and scope id of this template.
  return createVNode(IslandSlot, { slots, name, slotProps, fallback: fallback?.(), noSlotted })
}

/**
 * Slot placeholder in vnodes. See `renderSlotVNode`.
 */
export const IslandSlot = /* @__PURE__ */ defineComponent({
  name: 'IslandSlot',
  props: ['slots', 'name', 'slotProps', 'fallback', 'noSlotted'],
  inheritAttrs: false,
  ssrRender (
    _ctx: unknown,
    push: PushFn,
    instance: ComponentInternalInstance,
    attrs: Record<string, unknown> | undefined,
  ) {
    const { slots, name, slotProps, fallback, noSlotted } = instance.props as { slots: SSRSlots, name: string, slotProps?: Record<string, unknown>, fallback?: unknown[], noSlotted?: boolean }
    const scopeId = instance.vnode.scopeId
    const slotScopeIds = slotScopeIdsOf(instance, attrs)
    renderIslandPlaceholder(
      slots,
      name,
      slotProps ?? {},
      fallback ? fallbackPush => fallbackPush(renderVNodesToBuffer(fallback, instance, slotScopeIds)) : null,
      push,
      instance,
      scopeId && !noSlotted ? `${scopeId}-s ${slotScopeIds}` : slotScopeIds,
    )
  },
})

// A root `<slot>` placed in a child's slot content has the child as parent.
// Compare against the root's slots object instead.
function isIslandRootSlots (slots: unknown, instance: ComponentInternalInstance): boolean {
  const islands = ssrContextOf(instance)?.islands
  return !!islands && toRaw(slots) === islands.root?.component?.slots
}

function renderIslandPlaceholder (
  slots: SSRSlots,
  slotName: string,
  slotProps: Record<string, unknown>,
  fallbackRenderFn: SlotFallback | null,
  push: PushFn,
  parentComponent: ComponentInternalInstance,
  slotScopeId: string | undefined,
): boolean {
  if (!isIslandRootSlots(slots, parentComponent)) { return false }
  const { markers } = ssrContextOf(parentComponent)!.islands!

  // Buffer filled once the fallback HTML is known.
  // As an array, it also stops Vue from treating a slot holding only this placeholder as empty.
  const marker: SSRBuffer = []
  marker.hasAsync = true
  push(marker)
  const fallback: SSRBuffer = []
  const fallbackPush: PushFn = item => fallback.push(item)
  if (fallbackRenderFn) { fallbackRenderFn(fallbackPush) }
  marker.push(chain(unroll(fallback), (html): SSRBuffer => {
    const normalizedScopeId = slotScopeId?.trim().replace(/\s+/g, ' ') || null
    // A dynamic name can be a number or `undefined`, which Vue uses as a property key.
    const tuple: IslandSlotMarker = [String(slotName), markerProps(slotProps), normalizedScopeId, html]
    return [writeSlotMarker(markers, tuple)]
  }))
  return true
}
