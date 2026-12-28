import { Fragment, type VNode, createElementVNode } from 'vue'
import { anchorsIslandRoot } from '../utils/render-slots'
import {
  type DomToVNodeOptions,
  type IslandPlaceholderBudgets,
  createPlaceholderBudgets,
  createWalkContextForScope,
  parseHtml,
  parseVNodes,
  walkSiblings,
  wrapRoot,
} from './dom-walker'

/**
 * Parse an HTML string into a VNode tree.
 */
export function htmlToVNode (html: string, options: DomToVNodeOptions): VNode | undefined {
  const { content } = parseHtml(html)
  if (!content.firstChild) { return }
  const context = createWalkContextForScope(content, content, { ...options, adopt: false })

  const children = walkSiblings(content.firstChild, null, context)
  context.previousRuns = undefined
  context.previousRunLengths = undefined
  context.options = { ...context.options, previous: undefined }
  if (!anchorsIslandRoot(html, context.markerSets[0]!, Boolean(options.remote)) && (content.childNodes.length === 1 || (children.length === 1 && children[0]?.type === Fragment))) {
    return wrapRoot(children)
  }
  return createElementVNode(Fragment, null, children)
}

/**
 * Parse island HTML into sibling VNodes, for slot, fallback and teleport content.
 * Code that renders the result more than once must render copies made with `cloneVNodes`.
 */
export function htmlToVNodes (html: string, options: DomToVNodeOptions, placeholders: IslandPlaceholderBudgets = createPlaceholderBudgets(), namespace?: 'svg' | 'mathml'): VNode[] {
  return parseVNodes(html, options, placeholders, false, namespace)
}
