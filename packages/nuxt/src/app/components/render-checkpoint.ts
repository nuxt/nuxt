import { cloneVNode, defineComponent } from 'vue'
import type { ComponentInternalInstance, PropType, VNode } from 'vue'
import { ssrRenderVNode } from 'vue/server-renderer'
import { isArray, isPromise } from '@vue/shared'

import { useNuxtApp } from '../nuxt'
import type { SSRBufferItem } from './ssr-buffer'

const noop = () => {}

/**
 * Renders `vnode` (a page or a layout) in its place and, while a streamed response holds its head,
 * registers the async setup of that component in `ssrContext['~renderCheckpoints']` so the status
 * is decided after it.
 * @private
 */
export const RenderCheckpoint = defineComponent({
  name: 'NuxtRenderCheckpoint',
  props: {
    vnode: {
      type: Object as PropType<VNode>,
      required: true,
    },
  },
  ssrRender (ctx: { vnode: VNode }, push: (item: SSRBufferItem) => void, parent: ComponentInternalInstance, attrs?: Record<string, unknown>) {
    // `attrs` carries the fallthrough attributes and the scope ids
    let fallthrough: Record<string, unknown> | undefined
    const scopeIds: string[] = []
    for (const key in attrs) {
      if (key in parent.attrs) {
        (fallthrough ||= {})[key] = attrs[key]
      } else {
        scopeIds.push(key)
      }
    }
    const vnode = fallthrough ? cloneVNode(ctx.vnode, fallthrough, false, true) : ctx.vnode

    const checkpoints = useNuxtApp().ssrContext?.['~renderCheckpoints']
    const isAsyncWrapper = typeof vnode.type === 'object' && '__asyncLoader' in vnode.type
    const track = checkpoints
      ? (item: SSRBufferItem) => {
          const pending = isAsyncWrapper ? settleWrapped(item) : isPromise(item) ? item : undefined
          if (pending) {
            checkpoints.add(pending.then(noop, noop))
          }
          push(item)
        }
      : push

    ssrRenderVNode(track, vnode, parent, scopeIds.length ? scopeIds.join(' ') : undefined)
  },
})

/** An async component wrapper renders the loaded component as the only item of its buffer, once it has loaded. */
function settleWrapped (item: SSRBufferItem): Promise<unknown> | undefined {
  if (isPromise(item)) {
    return item.then(settleWrapped)
  }
  if (isArray(item)) {
    const inner = item.filter(isPromise)
    return inner.length ? Promise.all(inner) : undefined
  }
}
