import { cloneVNode } from 'vue'
import type { ComponentInternalInstance, VNode } from 'vue'
import { ssrRenderVNode } from 'vue/server-renderer'
import { isArray, isPromise } from '@vue/shared'

import { useNuxtApp } from '../nuxt'
import type { SSRBufferItem } from './ssr-buffer'

const noop = () => {}

/**
 * `ssrRender` for a component that renders a page or a layout as its root. It renders the root as
 * the component's render function would, and, while a streamed response holds its head, registers
 * the root's async setup in `ssrContext['~renderCheckpoints']` so the status is decided after it.
 * @private
 */
export function ssrRenderCheckpoint (ctx: { renderRoot: () => VNode | null | undefined }, push: (item: SSRBufferItem) => void, parent: ComponentInternalInstance, attrs?: Record<string, unknown>): void {
  const root = ctx.renderRoot()
  if (!root) {
    push('<!---->')
    return
  }

  // `attrs` carries the fallthrough attributes (when inherited) and the scope ids
  let fallthrough: Record<string, unknown> | undefined
  const scopeIds: string[] = []
  for (const key in attrs) {
    if (key in parent.attrs) {
      (fallthrough ||= {})[key] = attrs[key]
    } else {
      scopeIds.push(key)
    }
  }
  const vnode = fallthrough ? cloneVNode(root, fallthrough, false, true) : root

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
}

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
