import type {
  AttributeNode,
  CallExpression,
  CompoundExpressionNode,
  ConstantTypes,
  DirectiveNode,
  ElementNode,
  ElementTypes,
  ExpressionNode,
  JSChildNode,
  NodeTransform,
  NodeTypes,
  ObjectExpression,
  Property,
  RootNode,
  SimpleExpressionNode,
  SourceLocation,
  TemplateChildNode,
  TransformContext,
  VNodeCall,
} from '@vue/compiler-core'
import { genString } from 'knitwork'
import { normalize } from 'pathe'

const NODE_ROOT = 0 as NodeTypes.ROOT
const NODE_ELEMENT = 1 as NodeTypes.ELEMENT
const NODE_SIMPLE_EXPRESSION = 4 as NodeTypes.SIMPLE_EXPRESSION
const NODE_ATTRIBUTE = 6 as NodeTypes.ATTRIBUTE
const NODE_DIRECTIVE = 7 as NodeTypes.DIRECTIVE
const NODE_COMPOUND_EXPRESSION = 8 as NodeTypes.COMPOUND_EXPRESSION
const NODE_VNODE_CALL = 13 as NodeTypes.VNODE_CALL
const NODE_JS_CALL_EXPRESSION = 14 as NodeTypes.JS_CALL_EXPRESSION
const NODE_JS_OBJECT_EXPRESSION = 15 as NodeTypes.JS_OBJECT_EXPRESSION
const NODE_JS_PROPERTY = 16 as NodeTypes.JS_PROPERTY
const ELEMENT_COMPONENT = 1 as ElementTypes.COMPONENT
const CONST_NOT_CONSTANT = 0 as ConstantTypes.NOT_CONSTANT
const CONST_CAN_STRINGIFY = 3 as ConstantTypes.CAN_STRINGIFY

const LOC_STUB: SourceLocation = {
  start: { line: 1, column: 1, offset: 0 },
  end: { line: 1, column: 1, offset: 0 },
  source: '',
}

/**
 * Client chunk a `v-load-client` tag of `file` loads, or `undefined` when the scan found none.
 */
export type ClientTargetLookup = (file: string, tag: string) => { chunk: string, exportName: string, mount?: boolean } | undefined

/**
 * A `v-load-client` component whose render call is rewritten once the compile root exits.
 */
interface PendingBoundary {
  node: ElementNode & { ssrCodegenNode?: CallExpression }
  enabled: ExpressionNode | undefined
  target: ReturnType<ClientTargetLookup>
  /**
   * Whether the directive has the `.slots` modifier, as in `<Foo v-load-client.slots />`.
   * It also sends the client the slots the component does not render on the server.
   */
  allSlots: boolean
}

/**
 * How an element prop marks its component as a client target.
 * `alias` is the deprecated `nuxt-client` attribute or `:nuxt-client` binding.
 */
export type LoadClientPropKind = 'directive' | 'alias'

/**
 * Prop marked as found in an SSR compile.
 * The mark survives Vue's copy of slot content into the vnode branch, which compiles with `ssr: false`.
 */
type TaggedProp = (AttributeNode | DirectiveNode) & { __islandSsr?: true, __islandAlias?: true }

const BOUNDARY_IDENTIFIER = '_islandClientBoundary'
const RENDER_IDENTIFIER = '_islandRenderClient'
const BOUNDARY_MODULE = '#islands-v2/ssr/client-component'
const DIRECTIVE_NAME = 'load-client'
const ALIAS_NAME = 'nuxt-client'
const ALL_SLOTS_MODIFIER = 'slots'

// Pending `v-load-client` components of each compile root. A slot's vnode branch has its own root.
const PENDING = new WeakMap<RootNode, PendingBoundary[]>()

/**
 * Create the node transform that rewrites the SSR render call of each `v-load-client` component.
 * `<Counter v-load-client />` then renders through the islands helpers with its scanned chunk.
 */
export function createSsrLoadClientTransform (lookup: ClientTargetLookup): NodeTransform {
  return (node, context) => {
    if (node.type === NODE_ROOT) {
      const pending: PendingBoundary[] = []
      if (context.ssr) { tagSsrMarkers(node.children) }
      PENDING.set(node, pending)
      // Vue sets each element's codegen node in its exit hook, which runs before ours.
      // The calls are rewritten when the root exits, last.
      return () => finishRoot(pending, context)
    }

    if (node.type !== NODE_ELEMENT || node.tagType !== ELEMENT_COMPONENT) { return }
    let directive: DirectiveNode | undefined
    let binding: DirectiveNode | undefined
    let attribute: AttributeNode | DirectiveNode | undefined
    // Every marking prop is removed, so `nuxt-client` never renders as an attribute.
    for (let index = node.props.length - 1; index >= 0; index--) {
      const prop = node.props[index]! as TaggedProp
      const kind = loadClientPropKind(prop)
      if (!kind) { continue }
      node.props.splice(index, 1)
      if (prop.__islandAlias) { attribute = prop } else if (kind === 'directive') { directive = prop as DirectiveNode } else if (prop.type === NODE_DIRECTIVE) { binding = prop } else { attribute = prop }
    }
    // Legacy reads `:nuxt-client` first, then `nuxt-client`.
    const marker: TaggedProp | undefined = directive ?? binding ?? attribute
    if (!marker) { return }
    // A slot's vnode branch compiles with `ssr: false`. The mark tells it apart from a client build.
    if (!context.ssr && !marker.__islandSsr) { return }
    const enabled = marker.type === NODE_DIRECTIVE ? marker.exp : undefined
    PENDING.get(context.root)?.push({
      node,
      // A falsy `nuxt-client` value keeps the component static.
      enabled: enabled && (marker !== directive || marker.__islandAlias) ? toBooleanExpression(enabled) : enabled,
      target: lookup(normalize(context.filename), node.tag),
      allSlots: !!directive?.modifiers.some(modifier => modifier.content === ALL_SLOTS_MODIFIER),
    })
  }
}

/**
 * Tell whether an element prop marks its component as a client target, and how.
 * It is `v-load-client` itself, or the deprecated `nuxt-client` attribute and `:nuxt-client` binding.
 */
export function loadClientPropKind (prop: AttributeNode | DirectiveNode): LoadClientPropKind | undefined {
  if (prop.type === NODE_ATTRIBUTE) {
    // `<Counter nuxt-client />`
    return prop.name === ALIAS_NAME ? 'alias' : undefined
  }
  if (prop.name === DIRECTIVE_NAME) { return 'directive' }
  // `<Counter :nuxt-client="enabled" />`
  const arg = prop.arg
  if (prop.name === 'bind' && arg?.type === NODE_SIMPLE_EXPRESSION && arg.isStatic && arg.content === ALIAS_NAME) {
    return 'alias'
  }
}

function tagSsrMarkers (children: TemplateChildNode[]): void {
  for (const child of children) {
    if (child.type !== NODE_ELEMENT) { continue }
    for (let index = 0; index < child.props.length; index++) {
      const prop = child.props[index]!
      const kind = loadClientPropKind(prop)
      if (!kind) { continue }
      // Normalize `<Counter nuxt-client="flag" />` into a directive before Vue's expression
      // transform visits the element, so Vue processes the expression with the app's compiler.
      if (child.tagType === ELEMENT_COMPONENT && prop.type === NODE_ATTRIBUTE && prop.value?.content) {
        const converted: DirectiveNode & TaggedProp = {
          type: NODE_DIRECTIVE,
          name: DIRECTIVE_NAME,
          rawName: `v-${DIRECTIVE_NAME}`,
          exp: createSimpleExpression(prop.value.content, false, prop.value.loc),
          arg: undefined,
          modifiers: [],
          loc: prop.loc,
          __islandSsr: true,
          __islandAlias: true,
        }
        child.props[index] = converted
      } else {
        (prop as TaggedProp).__islandSsr = true
      }
    }
    tagSsrMarkers(child.children)
  }
}

function finishRoot (pending: PendingBoundary[], context: TransformContext): void {
  let used = false
  for (const entry of pending) {
    used = (context.ssr ? wrapSsrCall(entry, context) : wrapVNodeCall(entry)) || used
  }
  // The vnode branch shares `imports` with the SSR pass, so the import is added only once.
  if (used && !context.imports.some(item => item.path === BOUNDARY_MODULE)) {
    context.imports.push({
      exp: createSimpleExpression(
        `{ IslandClientBoundary as ${BOUNDARY_IDENTIFIER}, ssrRenderClientComponent as ${RENDER_IDENTIFIER} }`,
        false,
      ),
      path: BOUNDARY_MODULE,
    })
  }
}

function wrapSsrCall (entry: PendingBoundary, context: TransformContext): boolean {
  const call = entry.node.ssrCodegenNode
  if (!call || call.type !== NODE_JS_CALL_EXPRESSION) { return false }
  const callee = typeof call.callee === 'symbol' ? context.helperString(call.callee).slice(1) : call.callee
  const options = createObjectExpression(boundaryOptions(entry))
  // `_ssrRenderComponent(comp, props, slots, _parent)` becomes the helper call plus its options.
  if (callee === 'ssrRenderComponent') {
    call.callee = RENDER_IDENTIFIER
    call.arguments.push(options)
    return true
  }
  // `_ssrRenderVNode(_push, _createVNode(comp, props, slots), _parent)` becomes
  // `_push(_islandRenderClient(comp, props, slots, _parent, options))`.
  if (callee === 'ssrRenderVNode') {
    const [push, vnode, parent = '_parent'] = call.arguments as [string, CallExpression, string | undefined]
    const [component, props = 'null', slots = 'null'] = vnode.arguments
    const inner = createCallExpression(RENDER_IDENTIFIER, [component!, props, slots, parent, options])
    const args: CallExpression['arguments'] = [inner]
    // Vue's `ssrProcessComponent` appends `_scopeId` to `ssrCodegenNode.arguments` after node transforms.
    args.push = (...extra) => inner.arguments.push(...extra)
    call.callee = push
    call.arguments = args
    return true
  }
  return false
}

// Vnode branch of a slot. `_createVNode(comp, props, slots, patchFlag, dynamicProps)` becomes
// `_createVNode(_islandClientBoundary, { is: comp, props, ...options }, slots)`.
function wrapVNodeCall (entry: PendingBoundary): boolean {
  const call = entry.node.codegenNode as VNodeCall | undefined
  if (!call || call.type !== NODE_VNODE_CALL) { return false }
  call.props = createObjectExpression([
    createObjectProperty('is', asNode(call.tag as JSChildNode | string)),
    createObjectProperty('props', asNode(call.props ?? 'null')),
    ...boundaryOptions(entry),
  ])
  call.tag = BOUNDARY_IDENTIFIER
  call.patchFlag = undefined
  call.dynamicProps = undefined
  return true
}

function toBooleanExpression (exp: ExpressionNode): CompoundExpressionNode {
  return { type: NODE_COMPOUND_EXPRESSION, loc: exp.loc, children: ['!!(', exp, ')'] }
}

function boundaryOptions ({ enabled, target, allSlots }: PendingBoundary): Property[] {
  const properties: Property[] = []
  if (enabled) { properties.push(createObjectProperty('enabled', enabled)) }
  if (target) {
    properties.push(
      createObjectProperty('chunk', createSimpleExpression(genString(target.chunk), false)),
      createObjectProperty('exportName', createSimpleExpression(genString(target.exportName), false)),
    )
    if (target.mount) { properties.push(createObjectProperty('mount', createSimpleExpression('true', false))) }
    if (allSlots) { properties.push(createObjectProperty('allSlots', createSimpleExpression('true', false))) }
  }
  return properties
}

function asNode (value: JSChildNode | string): JSChildNode {
  return typeof value === 'string' ? createSimpleExpression(value, false) : value
}

export function createSimpleExpression (content: string, isStatic: boolean, loc: SourceLocation = LOC_STUB): SimpleExpressionNode {
  return {
    type: NODE_SIMPLE_EXPRESSION,
    loc,
    content,
    isStatic,
    constType: isStatic ? CONST_CAN_STRINGIFY : CONST_NOT_CONSTANT,
  }
}

function createCallExpression (callee: CallExpression['callee'], args: CallExpression['arguments']): CallExpression {
  return {
    type: NODE_JS_CALL_EXPRESSION,
    loc: LOC_STUB,
    callee,
    arguments: args,
  }
}

export function createObjectExpression (properties: Property[]): ObjectExpression {
  return {
    type: NODE_JS_OBJECT_EXPRESSION,
    loc: LOC_STUB,
    properties,
  }
}

export function createObjectProperty (key: string, value: JSChildNode): Property {
  return {
    type: NODE_JS_PROPERTY,
    loc: LOC_STUB,
    key: createSimpleExpression(key, true),
    value,
  }
}
