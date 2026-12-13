import type { ComponentInternalInstance, VNode } from 'vue'
// @ts-expect-error ssrUtils is not a public API
import { ssrUtils } from 'vue'
import { ssrRenderVNode } from 'vue/server-renderer'
import { isPromise } from '@vue/shared'
import type { SSRBuffer, SSRBufferItem } from '#app/components/ssr-buffer'

export type PushFn = (item: SSRBufferItem) => void
export type SSRSlot = (
  props: Record<string, unknown>,
  push?: PushFn,
  parent?: ComponentInternalInstance,
  scopeId?: string | null,
) => unknown
export type SSRSlots = Record<string, SSRSlot>
export type MaybePromise<T> = T | Promise<T>

export function renderVNodesToBuffer (
  children: unknown[],
  parent: ComponentInternalInstance,
  scopeId: string | null,
): SSRBuffer {
  // /!\ Don't put this at the top module level or it will be included in client bundles
  const { normalizeVNode }: { normalizeVNode: (child: unknown) => VNode } = ssrUtils
  const buffer: SSRBuffer = []
  const push: PushFn = item => buffer.push(item)
  for (const child of children) {
    ssrRenderVNode(push, normalizeVNode(child), parent, scopeId?.trim() || undefined)
  }
  return buffer
}

export function unroll (buffer: SSRBuffer): MaybePromise<string> {
  let html = ''
  for (let i = 0; i < buffer.length; i++) {
    const item = buffer[i]!
    if (typeof item === 'string') {
      html += item
      continue
    }
    if (isPromise(item)) { return unrollAsync(buffer, i, html) }
    const nested = unroll(item)
    if (typeof nested !== 'string') { return nested.then(rest => unrollAsync(buffer, i + 1, html + rest)) }
    html += nested
  }
  return html
}

export function unrollRecord (
  buffers: Record<string, SSRBuffer>,
): MaybePromise<Record<string, string> | undefined> {
  const names = Object.keys(buffers)
  if (names.length === 0) { return undefined }
  const result: Record<string, string> = {}
  let pending: Promise<void>[] | undefined
  for (const name of names) {
    const assigned = chain(unroll(buffers[name]!), (html) => {
      result[name] = html
    })
    if (isPromise(assigned)) { (pending ??= []).push(assigned) }
  }
  return pending ? Promise.all(pending).then(() => result) : result
}

export function chain<T, R> (
  value: MaybePromise<T>,
  fn: (value: T) => MaybePromise<R>,
): MaybePromise<R> {
  return isPromise(value) ? value.then(fn) : fn(value)
}

// Like Vue's `unrollBuffer`: items are read from the live buffer one at a time,
// so content pushed after an awaited item is still included.
async function unrollAsync (buffer: SSRBuffer, from: number, html: string): Promise<string> {
  for (let i = from; i < buffer.length; i++) {
    let item = buffer[i]!
    if (isPromise(item)) { item = await item }
    html += typeof item === 'string' ? item : await unroll(item)
  }
  return html
}
