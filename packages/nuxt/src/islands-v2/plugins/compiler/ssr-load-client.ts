import {
  type AttributeNode,
  type CallExpression,
  type DirectiveNode,
  type ElementNode,
  ElementTypes,
  type ExpressionNode,
  type JSChildNode,
  type NodeTransform,
  NodeTypes,
  type Property,
  type RootNode,
  type TemplateChildNode,
  type TransformContext,
  type VNodeCall,
  createCallExpression,
  createObjectExpression,
  createObjectProperty,
  createSimpleExpression,
  helperNameMap,
  processExpression,
} from '@vue/compiler-dom'
import { genString } from 'knitwork'
import { normalize } from 'pathe'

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
type TaggedProp = (AttributeNode | DirectiveNode) & { __islandSsr?: true }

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
    if (node.type === NodeTypes.ROOT) {
      const pending: PendingBoundary[] = []
      if (context.ssr) { tagSsrMarkers(node.children) }
      PENDING.set(node, pending)
      // Vue sets each element's codegen node in its exit hook, which runs before ours.
      // The calls are rewritten when the root exits, last.
      return () => finishRoot(pending, context)
    }

    if (node.type !== NodeTypes.ELEMENT || node.tagType !== ElementTypes.COMPONENT) { return }
    let directive: DirectiveNode | undefined
    let binding: DirectiveNode | undefined
    let attribute: AttributeNode | undefined
    // Every marking prop is removed, so `nuxt-client` never renders as an attribute.
    for (let index = node.props.length - 1; index >= 0; index--) {
      const prop = node.props[index]!
      const kind = loadClientPropKind(prop)
      if (!kind) { continue }
      node.props.splice(index, 1)
      if (kind === 'directive') { directive = prop as DirectiveNode } else if (prop.type === NodeTypes.DIRECTIVE) { binding = prop } else { attribute = prop }
    }
    // Legacy reads `:nuxt-client` first, then `nuxt-client`.
    const marker: TaggedProp | undefined = directive ?? binding ?? attribute
    if (!marker) { return }
    // A slot's vnode branch compiles with `ssr: false`. The mark tells it apart from a client build.
    if (!context.ssr && !marker.__islandSsr) { return }
    PENDING.get(context.root)?.push({
      node,
      enabled: marker.type === NodeTypes.DIRECTIVE ? marker.exp : attributeCondition(marker, context),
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
  if (prop.type === NodeTypes.ATTRIBUTE) {
    // `<Counter nuxt-client />`
    return prop.name === ALIAS_NAME ? 'alias' : undefined
  }
  if (prop.name === DIRECTIVE_NAME) { return 'directive' }
  // `<Counter :nuxt-client="enabled" />`
  const arg = prop.arg
  if (prop.name === 'bind' && arg?.type === NodeTypes.SIMPLE_EXPRESSION && arg.isStatic && arg.content === ALIAS_NAME) {
    return 'alias'
  }
}

// Legacy reads a non-empty value as an expression.
// `<Counter nuxt-client="flag" />` is `v-load-client="flag"`.
function attributeCondition (attribute: AttributeNode, context: TransformContext): ExpressionNode | undefined {
  const value = attribute.value
  if (!value?.content) { return }
  // Prefixed as Vue prefixes a directive expression, so `flag` becomes `_ctx.flag`.
  return processExpression(createSimpleExpression(value.content, false, value.loc), context)
}

function tagSsrMarkers (children: TemplateChildNode[]): void {
  for (const child of children) {
    if (child.type !== NodeTypes.ELEMENT) { continue }
    for (const prop of child.props) {
      if (loadClientPropKind(prop)) { (prop as TaggedProp).__islandSsr = true }
    }
    tagSsrMarkers(child.children)
  }
}

function finishRoot (pending: PendingBoundary[], context: TransformContext): void {
  let used = false
  for (const entry of pending) {
    used = (context.ssr ? wrapSsrCall(entry) : wrapVNodeCall(entry)) || used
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

function wrapSsrCall (entry: PendingBoundary): boolean {
  const call = entry.node.ssrCodegenNode
  if (!call || call.type !== NodeTypes.JS_CALL_EXPRESSION) { return false }
  const callee = typeof call.callee === 'symbol' ? helperNameMap[call.callee] : call.callee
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
    const [push, vnode] = call.arguments as [string, CallExpression]
    const [component, props = 'null', slots = 'null'] = vnode.arguments
    call.callee = push
    call.arguments = [createCallExpression(RENDER_IDENTIFIER, [component!, props, slots, '_parent', options])]
    return true
  }
  return false
}

// Vnode branch of a slot. `_createVNode(comp, props, slots, patchFlag, dynamicProps)` becomes
// `_createVNode(_islandClientBoundary, { is: comp, props, ...options }, slots)`.
function wrapVNodeCall (entry: PendingBoundary): boolean {
  const call = entry.node.codegenNode as VNodeCall | undefined
  if (!call || call.type !== NodeTypes.VNODE_CALL) { return false }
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
