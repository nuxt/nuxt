import { createVNode } from 'vue'
import type { ComponentInternalInstance, ComponentOptions, ConcreteComponent, VNode } from 'vue'
import { ssrRenderVNode } from 'vue/server-renderer'
import { isArray, isPromise } from '@vue/shared'

import { useNuxtApp } from '../nuxt'
import type { SSRBufferItem } from './ssr-buffer'

const noop = () => {}

/** Options read off a page component by app code rendering it, such as `Component.type.name` in a `<NuxtPage>` slot. */
const MIRRORED_OPTIONS = ['name', '__name', '__file', 'inheritAttrs'] as const

const checkpoints = new WeakMap<ConcreteComponent, ComponentOptions>()

/**
 * Wraps a page or layout vnode in a component that renders it in its place and, while a streamed
 * response holds its head, registers its async setup in `ssrContext['~renderCheckpoints']` so the
 * status is decided after it. The wrapper vnode carries the props, children and name of the
 * wrapped one.
 * @private
 */
export function renderCheckpoint (vnode: VNode): VNode {
  const type = vnode.type as ConcreteComponent
  let checkpoint = checkpoints.get(type)
  if (!checkpoint) {
    checkpoint = {
      ssrRender: (_ctx: unknown, push: (item: SSRBufferItem) => void, parent: ComponentInternalInstance, attrs?: Record<string, unknown>) => {
        ssrRenderTracked(createVNode(type, parent.vnode.props, parent.vnode.children), push, parent, attrs)
      },
    }
    for (const key of MIRRORED_OPTIONS) {
      if (key in type) {
        (checkpoint as Record<string, unknown>)[key] = (type as Record<string, unknown>)[key]
      }
    }
    checkpoints.set(type, checkpoint)
  }
  return createVNode(checkpoint, vnode.props, vnode.children)
}

function ssrRenderTracked (vnode: VNode, push: (item: SSRBufferItem) => void, parent: ComponentInternalInstance, attrs?: Record<string, unknown>) {
  // the page vnode takes its props from the wrapper vnode, so only the scope ids in `attrs` are added
  const scopeIds = Object.keys(attrs ?? {}).filter(key => !(key in parent.attrs))

  const pending = useNuxtApp().ssrContext?.['~renderCheckpoints']
  const isAsyncWrapper = typeof vnode.type === 'object' && '__asyncLoader' in vnode.type
  const track = pending
    ? (item: SSRBufferItem) => {
        const settled = isAsyncWrapper ? settleWrapped(item) : isPromise(item) ? item : undefined
        if (settled) {
          pending.add(settled.then(noop, noop))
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
