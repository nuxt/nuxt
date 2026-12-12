import { Fragment, type VNode, createElementVNode } from 'vue'
import { anchorsIslandRoot } from '../utils/render-slots'
import {
  type DomToVNodeOptions,
  type IslandPlaceholderBudgets,
  createPlaceholderBudgets,
  createWalkContextForScope,
  parseHtml,
  parseVNodes,
  walkNode,
  walkSiblings,
  wrapRoot,
} from './dom-walker'

/**
 * parse html string into a VNode tree
 */
export function htmlToVNode (html: string, options: DomToVNodeOptions): VNode | undefined {
  const { content } = parseHtml(html)
  if (!content.firstChild) { return }
  const context = createWalkContextForScope(content, content, { ...options, adopt: false })

  if (anchorsIslandRoot(html, context.markerSets[0]!)) {
    return createElementVNode(Fragment, null, walkSiblings(content.firstChild, null, context))
  }
  if (content.childNodes.length === 1) { return wrapRoot(walkNode(content.firstChild, context, null).vnodes) }
  const children = walkSiblings(content.firstChild, null, context)
  if (children.length === 1 && children[0]?.type === Fragment) { return children[0] }
  return createElementVNode(Fragment, null, children)
}

/**
 * Parse island HTML into sibling VNodes, for slot, fallback and teleport content.
 * Code that renders the result more than once must render copies made with `cloneVNodes`, not the result itself.
 */
export function htmlToVNodes (html: string, options: DomToVNodeOptions, placeholders: IslandPlaceholderBudgets = createPlaceholderBudgets()): VNode[] {
  return parseVNodes(html, options, placeholders)
}
