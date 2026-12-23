import type {
  ArrayExpression,
  CallExpression,
  ElementNode,
  ElementTypes,
  NodeTransform,
  NodeTypes,
  RootNode,
  TransformContext,
  VNodeCall,
} from '@vue/compiler-core'
import { createObjectExpression, createObjectProperty, createSimpleExpression } from './ssr-load-client.ts'

const NODE_ROOT = 0 as NodeTypes.ROOT
const NODE_ELEMENT = 1 as NodeTypes.ELEMENT
const NODE_VNODE_CALL = 13 as NodeTypes.VNODE_CALL
const NODE_JS_CALL_EXPRESSION = 14 as NodeTypes.JS_CALL_EXPRESSION
const NODE_JS_ARRAY_EXPRESSION = 17 as NodeTypes.JS_ARRAY_EXPRESSION
const ELEMENT_COMPONENT = 1 as ElementTypes.COMPONENT
const ELEMENT_SLOT = 2 as ElementTypes.SLOT

const SLOT_IDENTIFIER = '_islandRenderSlotVNode'
const SLOT_IMPORT = { name: `{ renderSlotVNode as ${SLOT_IDENTIFIER} }`, path: '#islands-v2/ssr/slot' }
const TELEPORT_IDENTIFIER = '_islandTeleport'
const TELEPORT_IMPORT = { name: `{ IslandTeleport as ${TELEPORT_IDENTIFIER} }`, path: '#islands-v2/ssr/teleport' }

const ELEMENTS = new WeakMap<RootNode, ElementNode[]>()

/**
 * Rewrite each `<slot>` and `<Teleport>` in the vnode branch of an SSR slot to its islands counterpart.
 * Slot content of a component with a render function, such as `<NuxtIsland>`, comes from that branch.
 */
export const ssrVNodeBranchTransform: NodeTransform = (node, context) => {
  // Only the vnode branch compiles with `ssr: false` in an SSR compile.
  if (!context.inSSR || context.ssr) { return }
  if (node.type === NODE_ROOT) {
    const elements: ElementNode[] = []
    ELEMENTS.set(node, elements)
    // `v-if` and `v-for` still read the calls Vue generated, so they are rewritten when the root exits, last.
    return () => {
      for (const element of elements) { rewriteCall(element.codegenNode as CallExpression | VNodeCall | undefined, context) }
    }
  }
  if (node.type === NODE_ELEMENT && (node.tagType === ELEMENT_SLOT || node.tagType === ELEMENT_COMPONENT)) {
    ELEMENTS.get(context.root)?.push(node)
  }
}

function rewriteCall (call: CallExpression | VNodeCall | undefined, context: TransformContext): void {
  if (call?.type === NODE_JS_CALL_EXPRESSION && isHelper(call.callee, '_renderSlot', context)) {
    call.callee = SLOT_IDENTIFIER
    addImport(SLOT_IMPORT, context)
  } else if (call?.type === NODE_VNODE_CALL && isHelper(call.tag, '_Teleport', context)) {
    // `_createVNode(_Teleport, props, [child])` becomes
    // `_createVNode(_islandTeleport, { props, content: [child] })`.
    const content: ArrayExpression = { type: NODE_JS_ARRAY_EXPRESSION, loc: call.loc, elements: (call.children ?? []) as ArrayExpression['elements'] }
    call.tag = TELEPORT_IDENTIFIER
    call.props = createObjectExpression([
      createObjectProperty('props', call.props ?? createSimpleExpression('null', false)),
      createObjectProperty('content', content),
    ])
    call.children = undefined
    call.patchFlag = undefined
    call.dynamicProps = undefined
    addImport(TELEPORT_IMPORT, context)
  }
}

function isHelper (value: unknown, name: string, context: TransformContext): boolean {
  return typeof value === 'symbol' && context.helperString(value) === name
}

// The vnode branches of a template share `imports`.
function addImport ({ name, path }: { name: string, path: string }, context: TransformContext): void {
  if (!context.imports.some(item => item.path === path)) {
    context.imports.push({ exp: createSimpleExpression(name, false), path })
  }
}
