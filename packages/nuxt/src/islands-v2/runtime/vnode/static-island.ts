import { Fragment, Static, createCommentVNode, createElementVNode, createStaticVNode } from 'vue'
import type { VNode } from 'vue'
import { escapeHtml } from '@vue/shared'

const FRAGMENT_START = '['
const FRAGMENT_START_FALLBACK = '[!'
const FRAGMENT_END = ']'

export interface StaticIsland {
  vnode: VNode
  html: string
}

/**
 * Hydrate an island whose HTML carries no marker comments as a single static node.
 * Returns `undefined` when the root cannot be adopted this way and needs the DOM walk.
 */
export function staticIslandOf (start: Node): StaticIsland | undefined {
  if (start.nodeType === Node.ELEMENT_NODE) {
    return { vnode: createStaticVNode('', 1), html: (start as Element).outerHTML }
  }
  if (start.nodeType === Node.TEXT_NODE) {
    return { vnode: createStaticVNode('', 1), html: escapeHtml((start as Text).data) }
  }
  if (start.nodeType !== Node.COMMENT_NODE) { return }

  const data = (start as Comment).data
  if (data !== FRAGMENT_START && data !== FRAGMENT_START_FALLBACK) { return }

  let count = 0
  let html = ''
  for (let node = start.nextSibling; node; node = node.nextSibling) {
    if (node.nodeType === Node.COMMENT_NODE) {
      // A comment among the root nodes cannot be serialised for a static run.
      // Wrap in a Fragment so Vue pairs both `<!--[-->` and `<!--]-->` on hydration and unmount.
      return (node as Comment).data === FRAGMENT_END && count > 0 && html
        ? { vnode: createElementVNode(Fragment, null, [createStaticVNode('', count)]), html }
        : undefined
    }
    if (node.nodeType === Node.ELEMENT_NODE) {
      html += (node as Element).outerHTML
    } else if (node.nodeType === Node.TEXT_NODE) {
      html += escapeHtml((node as Text).data)
    } else {
      return
    }
    count++
  }
}

/**
 * The tree of a fetched island whose HTML carries no marker comments.
 */
export function staticTreeOf (html: string, previous: VNode | undefined): VNode {
  // empty response
  if (!html) { return createCommentVNode() }
  // if previous is static and matches the HTML, reuse it
  // a vnode created here holds the HTML it shows, whatever its root nodes are.
  // a hydrated one holds what Vue adopted, which for a text root is its unescaped text.
  const reusable = typeof previous?.key === 'symbol' || (previous?.el as Node | null | undefined)?.nodeType === Node.ELEMENT_NODE
  if (previous?.type === Static && previous.children === html && reusable) { return previous }
  const vnode = createStaticVNode(html, 1)

  // assign a unique key to force Vue to replace the previous tree instead of patching it.
  vnode.key = Symbol()
  // Vue rebuilds a cloned vnode's key from its props, so the key is kept there too.
  vnode.props = { key: vnode.key }
  return vnode
}
