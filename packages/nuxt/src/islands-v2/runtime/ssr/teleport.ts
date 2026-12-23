import type { ComponentInternalInstance, VNode } from 'vue'
import { Teleport, createVNode, defineComponent, getCurrentInstance } from 'vue'
import { ssrRenderVNode, ssrRenderTeleport as vueSsrRenderTeleport } from 'vue/server-renderer'
import { type IslandTeleportMarker, writeMarker } from '../utils/markers'
import type { SSRBuffer } from '#app/components/ssr-buffer'
import { ssrContextOf } from './render-state'
import { type PushFn, chain, slotScopeIdsOf, unroll } from './buffer'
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
 * Teleport in vnodes, rendered with `ssrRenderTeleport`.
 * Compiled SSR code creates it in place of `<Teleport>` in slot content rendered as vnodes.
 * It is also the enabled teleport of a nested island, with the slots in its content filled.
 */
export const IslandTeleport = /* @__PURE__ */ defineComponent({
  name: 'IslandTeleport',
  props: ['props', 'content'],
  inheritAttrs: false,
  ssrRender (
    _ctx: unknown,
    push: PushFn,
    instance: ComponentInternalInstance,
    attrs: Record<string, unknown> | undefined,
  ) {
    const { props, content } = instance.props as { props: Record<string, any> | null, content: VNode[] }
    const { to, disabled } = props ?? {}
    const slotScopeIds = slotScopeIdsOf(instance, attrs)
    if (!to || typeof to !== 'string') {
      // Vue warns about the target and renders nothing.
      ssrRenderVNode(push, createVNode(Teleport, props), instance)
      return
    }
    ssrRenderTeleport(push, (contentPush) => {
      for (const vnode of content) { ssrRenderVNode(contentPush, vnode, instance, slotScopeIds) }
    }, to, disabled || disabled === '', instance)
  },
})
