import type { ComponentInternalInstance, VNode } from 'vue'
import { defineComponent, getCurrentInstance } from 'vue'
import { ssrRenderVNode, ssrRenderTeleport as vueSsrRenderTeleport } from 'vue/server-renderer'
import { type IslandTeleportMarker, writeMarker } from '../utils/markers'
import type { SSRBuffer } from '#app/components/ssr-buffer'
import { ssrContextOf } from './render-state'
import { type PushFn, chain, unroll } from './buffer'
import { insideClientComponent } from './client-component'

/**
 * Render a teleport like Vue's `ssrRenderTeleport`.
 * During an island render, it first writes a teleport marker. See `IslandTeleportMarker`.
 * Compiled SSR code imports it from `ssr-runtime.ts`.
 */
export function ssrRenderTeleport (
  parentPush: PushFn,
  contentRenderFn: (push: PushFn) => void,
  target: string,
  disabled: boolean,
  parentComponent: ComponentInternalInstance,
): void {
  const markers = ssrContextOf(parentComponent)?.islands?.markers
  // `getCurrentInstance()` is the component whose template holds the teleport, even in slot content.
  if (!markers || insideClientComponent(getCurrentInstance())) {
    vueSsrRenderTeleport(parentPush, contentRenderFn, target, disabled, parentComponent)
    return
  }
  const open = (html?: string): string => {
    const tuple: IslandTeleportMarker = [target, !!disabled]
    if (html !== undefined) { tuple.push(html) }
    return writeMarker(markers, 'teleport', tuple)
  }
  // Disabled content renders inline, so the client reads it from the DOM, not from the marker.
  if (disabled) {
    parentPush(open())
    vueSsrRenderTeleport(parentPush, contentRenderFn, target, disabled, parentComponent)
    return
  }

  // Placeholder for the marker, filled once the content HTML is known. That may be async.
  const marker: SSRBuffer = []
  marker.hasAsync = true
  parentPush(marker)
  const content: SSRBuffer = []
  contentRenderFn(item => content.push(item))
  marker.push(chain(unroll(content), (html): SSRBuffer => [open(html), '<!--teleport start--><!--teleport end-->']))
}

/**
 * Enabled teleport of an island nested in the island being rendered.
 * It gets a marker of the outer island, holding its content with the slots filled.
 */
export const NestedIslandTeleport = /* @__PURE__ */ defineComponent({
  name: 'NestedIslandTeleport',
  props: ['to', 'content'],
  ssrRender (_ctx: unknown, push: PushFn, instance: ComponentInternalInstance, attrs: Record<string, unknown> | undefined) {
    // `attrs` only holds the slot scope ids Vue passes to a component in a slot.
    const slotScopeIds = Object.keys(attrs ?? {}).join(' ') || undefined
    const { to, content } = instance.props as { to: string, content: VNode[] }
    ssrRenderTeleport(push, (contentPush) => {
      for (const vnode of content) { ssrRenderVNode(contentPush, vnode, instance, slotScopeIds) }
    }, to, false, instance)
  },
})
