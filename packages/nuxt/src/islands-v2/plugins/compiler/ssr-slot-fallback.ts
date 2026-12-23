import type {
  CallExpression,
  ElementNode,
  ElementTypes,
  FunctionExpression,
  NodeTransform,
  NodeTypes,
} from '@vue/compiler-core'

const NODE_ELEMENT = 1 as NodeTypes.ELEMENT
const NODE_JS_FUNCTION_EXPRESSION = 18 as NodeTypes.JS_FUNCTION_EXPRESSION
const ELEMENT_SLOT = 2 as ElementTypes.SLOT
const SLOT_HELPERS = new Set(['_ssrRenderSlot', '_ssrRenderSlotInner'])

/**
 * Give the fallback closure of each SSR `ssrRenderSlot` and `ssrRenderSlotInner` call a `_push` parameter.
 * The islands helpers can then render the fallback of `<slot>Default</slot>` into their own buffer.
 */
export const ssrSlotFallbackTransform: NodeTransform = (node, context) => {
  if (!context.ssr || node.type !== NODE_ELEMENT || node.tagType !== ELEMENT_SLOT || node.children.length === 0) { return }
  // Vue's own transform has set the call already.
  const call = (node as ElementNode & { ssrCodegenNode?: CallExpression }).ssrCodegenNode
  if (!call || typeof call.callee !== 'symbol' || !SLOT_HELPERS.has(context.helperString(call.callee))) { return }
  // Vue builds the closure `() => { _push(...) }` at codegen, after every node transform.
  // It stores it as the fourth argument, and the setter adds the parameter then.
  let fallback = call.arguments[3]
  Object.defineProperty(call.arguments, 3, {
    configurable: true,
    enumerable: true,
    get: () => fallback,
    set (value: typeof fallback) {
      if ((value as { type?: NodeTypes }).type === NODE_JS_FUNCTION_EXPRESSION) { (value as FunctionExpression).params = ['_push'] }
      fallback = value
    },
  })
}
