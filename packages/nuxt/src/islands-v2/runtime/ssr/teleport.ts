import type { ComponentInternalInstance } from 'vue'
import { getCurrentInstance } from 'vue'
import { ssrRenderTeleport as vueSsrRenderTeleport } from 'vue/server-renderer'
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
  vueSsrRenderTeleport(
    parentPush,
    push =>
      contentRenderFn((item) => {
        content.push(item)
        push(item)
      }),
    target,
    disabled,
    parentComponent,
  )
  marker.push(chain(unroll(content), (html): SSRBuffer => [open(html)]))
}
