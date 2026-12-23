import { createRequire } from 'node:module'
import type { AttributeNode, BindingMetadata, ElementNode, ExpressionNode, NodeTransform, RootNode, SourceLocation } from '@vue/compiler-core'
import { camelize } from '@vue/shared'
import type { Diagnostic } from 'nostics'
import { componentDiagnostics, isWithinDir, pageDiagnostics } from '@nuxt/kit/internal'
import { parseModule } from '../utils/parse.ts'

type Finding =
  | { code: 'NUXT_B3014', loc: SourceLocation, params: { component: string, directive: string } }
  | { code: 'NUXT_B3015', loc: SourceLocation, params: { component: string, prop: string, value: string } }
  | { code: 'NUXT_B3020', loc: SourceLocation, params: { component: string, prop: string } }
  | { code: 'NUXT_B4025', loc: SourceLocation, params: { tag: string, attribute: string, to: string } }

export interface TemplateDiagnosticsOptions {
  /** Whether a path matches a route the app can render. Return `undefined` to skip the `<NuxtLink>` check. */
  getRouteMatcher?: () => ((path: string) => boolean) | undefined
  /** Tag names (in any casing a template may use) of components that only render on the server. */
  getServerComponents?: () => { has: (tag: string) => boolean } | undefined
  /** Declared camelized prop names of a server component tag, or `undefined` to skip undeclared-prop checks. */
  getServerComponentProps?: (tag: string) => ReadonlySet<string> | undefined
  /** The path shown for a file in messages and `sources`. */
  displayPath?: (file: string) => string
  /** Whether a file is checked. Defaults to every file. */
  filter?: (file: string) => boolean
  /**
   * Called once for each new warning, until a compile of the file no longer raises it. `id` names the
   * finding by its file, code, params and place among identical findings, so it survives an edit that
   * moves the finding, which is reported as a new warning and the resolution of the old one.
   */
  onWarning?: (diagnostic: Diagnostic<unknown>, id: string) => void
  /** Called with the diagnostic and id `onWarning` received, once a compile of the file no longer raises it. */
  onWarningResolved?: (diagnostic: Diagnostic<unknown>, id: string) => void
}

const NODE_ROOT = 0
const NODE_ELEMENT = 1
const NODE_SIMPLE_EXPRESSION = 4
const NODE_ATTRIBUTE = 6
const NODE_DIRECTIVE = 7
const ELEMENT_COMPONENT = 1

const NUXT_LINK_TAGS = new Set(['NuxtLink', 'nuxt-link'])
const NUXT_ISLAND_TAGS = new Set(['NuxtIsland', 'nuxt-island'])
const ISLAND_SERIALIZED_PROPS = new Set(['props', 'context'])
const LINK_TARGET_PROPS = new Set(['to', 'href', 'external'])
const RESERVED_PROPS = new Set(['key', 'ref', 'ref_for', 'ref_key'])
const SERVER_COMPONENT_WRAPPER_PROPS = new Set([...RESERVED_PROPS, 'is', 'lazy', 'nuxt-client'])
const IDENTIFIER_RE = /^[$A-Z_][\w$]*$/i

/**
 * A Vue compiler node transform that checks templates against what Nuxt knows about the app:
 * its page routes and its server components.
 *
 * Each file is checked once per compile. A warning is printed when it first appears in a file
 * and forgotten once a compile of the file, for any environment, no longer raises it.
 */
export function createTemplateDiagnostics (options: TemplateDiagnosticsOptions = {}): { nodeTransform: NodeTransform, forget: (path: string) => void } {
  const displayPath = options.displayPath ?? ((file: string) => file)
  const files = new Map<string, Map<string, [Diagnostic<unknown>, string]>>()
  const scripts = new WeakMap<RootNode, Map<string, string | undefined>>()

  const nodeTransform: NodeTransform = (node, context) => {
    // the vnode fallback branches of an SSR compile are checked as part of it
    if (node.type !== NODE_ROOT || !context.filename || typeof node.source !== 'string' || (context.inSSR && !context.ssr)) {
      return
    }
    const root = node
    const file = context.filename.split('?')[0]!
    if (options.filter && !options.filter(file)) {
      return
    }
    const bindings: BindingMetadata = context.bindingMetadata || {}
    const isLocal = (tag: string) => !!bindings[tag]
    const matchRoute = options.getRouteMatcher?.()
    const serverComponents = options.getServerComponents?.()
    const findings: Finding[] = []
    let scope: ReadonlySet<string> = new Set()

    const visit = (children: RootNode['children']) => {
      for (const child of children) {
        if (child.type !== NODE_ELEMENT) {
          continue
        }
        const outer = scope
        scope = withScopedNames(outer, child, 'for')
        checkElement(child)
        scope = withScopedNames(scope, child, 'slot')
        visit(child.children)
        scope = outer
      }
    }

    const checkElement = (element: ElementNode) => {
      if (element.tagType !== ELEMENT_COMPONENT || isLocal(element.tag)) {
        return
      }
      if (matchRoute && NUXT_LINK_TAGS.has(element.tag)) {
        checkLink(element, matchRoute)
      }
      if (serverComponents?.has(element.tag)) {
        checkServerComponent(element)
      }
      if (NUXT_ISLAND_TAGS.has(element.tag)) {
        checkIsland(element)
      }
    }

    const checkLink = (element: ElementNode, matchRoute: (path: string) => boolean) => {
      let target: AttributeNode | undefined
      for (const prop of element.props) {
        if (prop.type === NODE_ATTRIBUTE) {
          if (prop.name === 'external') {
            return
          }
          if (prop.name === 'to' || prop.name === 'href') {
            target = prop
          }
        } else if (prop.name === 'bind') {
          if (prop.arg?.type !== NODE_SIMPLE_EXPRESSION || !prop.arg.isStatic || LINK_TARGET_PROPS.has(prop.arg.content)) {
            return
          }
        }
      }
      const to = target?.value?.content
      const path = to && toRoutePath(to)
      if (path && !matchRoute(path)) {
        findings.push({ code: 'NUXT_B4025', loc: target!.loc, params: { tag: element.tag, attribute: target!.name, to } })
      }
    }

    const checkServerComponent = (element: ElementNode) => {
      const declaredProps = options.getServerComponentProps?.(element.tag)
      for (const prop of element.props) {
        if (prop.type === NODE_ATTRIBUTE) {
          if (declaredProps && !SERVER_COMPONENT_WRAPPER_PROPS.has(prop.name) && !prop.name.startsWith('data-v-') && !declaredProps.has(camelize(prop.name))) {
            findings.push({ code: 'NUXT_B3020', loc: prop.loc, params: { component: element.tag, prop: prop.name } })
          }
          continue
        }
        if (prop.name === 'model' || (prop.name === 'on' && prop.arg?.type === NODE_SIMPLE_EXPRESSION && prop.arg.isStatic && prop.arg.content !== 'error')) {
          findings.push({ code: 'NUXT_B3014', loc: prop.loc, params: { component: element.tag, directive: prop.rawName || `v-${prop.name}` } })
          continue
        }
        if (prop.name !== 'bind' || !prop.exp || prop.arg?.type !== NODE_SIMPLE_EXPRESSION || !prop.arg.isStatic || RESERVED_PROPS.has(prop.arg.content)) {
          continue
        }
        const propName = prop.arg.content
        if (declaredProps && !SERVER_COMPONENT_WRAPPER_PROPS.has(propName) && !propName.startsWith('data-v-') && !declaredProps.has(camelize(propName))) {
          findings.push({ code: 'NUXT_B3020', loc: prop.loc, params: { component: element.tag, prop: propName } })
        }
        const value = describeExpression(prop.exp)
        if (value) {
          findings.push({ code: 'NUXT_B3015', loc: prop.loc, params: { component: element.tag, prop: propName, value } })
        }
      }
    }

    const checkIsland = (element: ElementNode) => {
      const name = element.props.find(prop => prop.type === NODE_ATTRIBUTE && prop.name === 'name') as AttributeNode | undefined
      const hasSource = element.props.some(prop =>
        (prop.type === NODE_ATTRIBUTE && prop.name === 'source')
        || (prop.type === NODE_DIRECTIVE && prop.name === 'bind' && prop.arg?.type === NODE_SIMPLE_EXPRESSION && prop.arg.isStatic && prop.arg.content === 'source'),
      )
      const islandName = name?.value?.content
      const declaredProps = islandName && !hasSource ? options.getServerComponentProps?.(islandName) : undefined
      const component = name?.value ? `${element.tag} name="${name.value.content}"` : element.tag
      for (const prop of element.props) {
        if (prop.type !== NODE_DIRECTIVE || prop.name !== 'bind' || prop.arg?.type !== NODE_SIMPLE_EXPRESSION || !prop.arg.isStatic || !ISLAND_SERIALIZED_PROPS.has(prop.arg.content)) {
          continue
        }
        const ast = prop.exp?.ast as EstreeLike | null | undefined
        if (ast?.type !== 'ObjectExpression') {
          continue
        }
        for (const property of ast.properties || []) {
          const key = property.computed ? undefined : property.key?.name ?? property.key?.value
          if (declaredProps && prop.arg.content === 'props' && typeof key === 'string' && !key.startsWith('data-v-') && !declaredProps.has(camelize(key))) {
            findings.push({ code: 'NUXT_B3020', loc: prop.loc, params: { component: islandName!, prop: key } })
          }
          const value = property.type === 'ObjectProperty' ? property.value : property.type === 'ObjectMethod' ? property : undefined
          const described = value && describeNode(value)
          if (described) {
            findings.push({ code: 'NUXT_B3015', loc: prop.loc, params: { component, prop: typeof key === 'string' ? key : prop.arg.content, value: described } })
          }
        }
      }
    }

    const describeExpression = (exp: ExpressionNode): string | undefined => {
      if (exp.ast) {
        return describeNode(exp.ast as EstreeLike)
      }
      if (exp.ast === null) {
        return describeBinding(exp.loc.source.trim())
      }
    }

    const describeBinding = (name: string): string | undefined => {
      if (!IDENTIFIER_RE.test(name) || scope.has(name) || bindings[name] !== 'setup-const') {
        return
      }
      let declarations = scripts.get(root)
      if (!declarations) {
        declarations = readSetupDeclarations(root.source, file)
        scripts.set(root, declarations)
      }
      return declarations.get(name)
    }

    const describeNode = (node: EstreeLike): string | undefined => {
      switch (node.type) {
        case 'ArrowFunctionExpression':
        case 'FunctionExpression':
        case 'ObjectMethod':
          return 'a function'
        case 'ClassExpression':
          return 'a class'
        case 'NewExpression':
          return 'a class instance'
        case 'Identifier':
          return describeBinding(node.name!)
        case 'ParenthesizedExpression':
        case 'TSAsExpression':
        case 'TSSatisfiesExpression':
        case 'TSNonNullExpression':
          return node.expression && describeNode(node.expression)
        case 'ConditionalExpression':
          return (node.consequent && describeNode(node.consequent)) || (node.alternate && describeNode(node.alternate))
        case 'LogicalExpression':
          return (node.left && describeNode(node.left)) || (node.right && describeNode(node.right))
        case 'ObjectExpression':
          for (const property of node.properties || []) {
            const value = property.type === 'ObjectProperty' ? property.value : property.type === 'ObjectMethod' ? property : undefined
            const described = value && describeNode(value)
            if (described) {
              return described
            }
          }
          return
        case 'ArrayExpression':
          for (const element of node.elements || []) {
            const described = element && describeNode(element)
            if (described) {
              return described
            }
          }
      }
    }

    visit(root.children)
    return () => finalise(file, findings)
  }

  function finalise (file: string, findings: Finding[]) {
    const reported = files.get(file) ?? new Map<string, [Diagnostic<unknown>, string]>()
    const keyOf = ({ code, loc: { start }, params }: Finding) => `${code}:${start.offset}:${start.line}:${start.column}:${JSON.stringify(params)}`
    const keys = new Set(findings.map(keyOf))
    // ids of findings still raised, which a new finding must not take
    const held = new Set([...reported].filter(([key]) => keys.has(key)).map(([, [, id]]) => id))
    const occurrences = new Map<string, number>()
    for (const finding of findings) {
      const key = keyOf(finding)
      const identity = `${file}:${finding.code}:${JSON.stringify(finding.params)}`
      let occurrence = occurrences.get(identity) ?? 0
      occurrences.set(identity, occurrence + 1)
      if (!reported.has(key)) {
        while (held.has(`${identity}:${occurrence}`)) {
          occurrence++
        }
        const diagnostic = report(finding, file)
        const id = `${identity}:${occurrence}`
        held.add(id)
        reported.set(key, [diagnostic, id])
        options.onWarning?.(diagnostic, id)
      }
    }
    for (const [key, [diagnostic, id]] of reported) {
      if (!keys.has(key)) {
        reported.delete(key)
        options.onWarningResolved?.(diagnostic, id)
      }
    }
    if (reported.size) {
      files.set(file, reported)
    } else {
      files.delete(file)
    }
  }

  function report (finding: Finding, file: string): Diagnostic<unknown> {
    const { line, column } = finding.loc.start
    const params = { file: displayPath(file), sources: [`${displayPath(file)}:${line}:${column}`] }
    const diagnostic: Diagnostic<unknown> = finding.code === 'NUXT_B3014'
      ? componentDiagnostics.NUXT_B3014({ ...finding.params, ...params })
      : finding.code === 'NUXT_B3015'
        ? componentDiagnostics.NUXT_B3015({ ...finding.params, ...params })
        : finding.code === 'NUXT_B3020'
          ? componentDiagnostics.NUXT_B3020({ ...finding.params, ...params })
          : pageDiagnostics.NUXT_B4025({ ...finding.params, ...params })
    // the compiler's own frames say nothing about the template
    diagnostic.stack = `${diagnostic.name}: ${diagnostic.message}`
    return diagnostic
  }

  /** Resolve the findings of `path`, and of every file under it, once it is deleted. */
  const forget = (path: string) => {
    for (const file of [...files.keys()]) {
      if (isWithinDir(file, path)) {
        finalise(file, [])
      }
    }
  }

  return { nodeTransform, forget }
}

interface EstreeLike {
  type: string
  name?: string
  computed?: boolean
  key?: { name?: string, value?: unknown }
  expression?: EstreeLike
  consequent?: EstreeLike
  alternate?: EstreeLike
  left?: EstreeLike
  right?: EstreeLike
  value?: EstreeLike
  properties?: EstreeLike[]
  elements?: (EstreeLike | null)[]
}

const SCOPED_NAME_RE = /[$A-Z_][\w$]*/gi
const FOR_SOURCE_RE = /\s+(?:in|of)\s+/

/** `scope` with the names an element's `v-for` alias or `v-slot` props declare. */
function withScopedNames (scope: ReadonlySet<string>, element: ElementNode, directive: 'for' | 'slot'): ReadonlySet<string> {
  const names: string[] = []
  for (const prop of element.props) {
    if (prop.type === NODE_DIRECTIVE && prop.name === directive && prop.exp) {
      const source = directive === 'for' ? prop.exp.loc.source.split(FOR_SOURCE_RE)[0]! : prop.exp.loc.source
      names.push(...source.match(SCOPED_NAME_RE) || [])
    }
  }
  return names.length ? new Set([...scope, ...names]) : scope
}

/** The router path a static link target points at, or `undefined` when it is not an absolute in-app path. */
function toRoutePath (to: string): string | undefined {
  if (!to.startsWith('/') || to.startsWith('//')) {
    return
  }
  const path = to.replace(/[?#].*$/, '')
  return path.length > 1 ? path.replace(/\/+$/, '') || '/' : path
}

const SCRIPT_SETUP_RE = /<script(\s[^>]*\bsetup\b[^>]*)>([\s\S]*?)<\/script>/i

let cachedParseSfc: typeof import('vue/compiler-sfc').parse | null | undefined
function getParseSfc (): typeof import('vue/compiler-sfc').parse | undefined {
  if (cachedParseSfc === undefined) {
    try {
      cachedParseSfc = (createRequire(import.meta.url)('vue/compiler-sfc') as typeof import('vue/compiler-sfc')).parse
    } catch {
      cachedParseSfc = null
    }
  }
  return cachedParseSfc ?? undefined
}

/**
 * Extract the camelized prop names statically declared by a `.vue` SFC, or `undefined` when the
 * component's prop set cannot be statically determined (e.g. external type imports, `extends`, `mixins`, spreads).
 */
export function readDeclaredComponentProps (source: string, file: string): ReadonlySet<string> | undefined {
  const parseSfc = getParseSfc()
  if (!parseSfc) { return }
  const { descriptor, errors } = parseSfc(source, { filename: file, sourceMap: false })
  if (errors.length > 0) { return }
  if (descriptor.script?.src || descriptor.scriptSetup?.src) { return }

  const props = new Set<string>()
  if (descriptor.script) {
    const lang = descriptor.script.lang || 'ts'
    if (!collectOptionsProps(descriptor.script.content, `${file}.${lang}`, props)) {
      return
    }
  }
  if (descriptor.scriptSetup) {
    const lang = descriptor.scriptSetup.lang || 'ts'
    if (!collectSetupProps(descriptor.scriptSetup.content, `${file}.setup.${lang}`, props)) {
      return
    }
  }
  return props
}

function collectOptionsProps (code: string, filename: string, props: Set<string>): boolean {
  let program: any
  try {
    program = parseModule(code, filename).program
  } catch {
    return false
  }
  for (const statement of program.body) {
    if (statement.type !== 'ExportDefaultDeclaration') { continue }
    let decl = statement.declaration
    if (decl.type === 'CallExpression' && decl.callee?.type === 'Identifier' && (decl.callee.name === 'defineComponent' || decl.callee.name === 'defineNuxtComponent')) {
      decl = decl.arguments[0]
    }
    if (!decl) { continue }
    if (decl.type !== 'ObjectExpression') { return false }
    for (const property of decl.properties || []) {
      if (property.type === 'SpreadElement') { return false }
      const key = property.computed ? staticStringOf(property.key) : property.key?.name ?? property.key?.value
      // A computed key that is not a static string may be `props`.
      if (property.computed && key === undefined) { return false }
      if (key === 'extends' || key === 'mixins') { return false }
      if (key === 'props') {
        if (!collectRuntimePropsNode(property.value, props)) { return false }
      }
    }
  }
  return true
}

function staticStringOf (node: any): string | undefined {
  if (node?.type === 'Literal' && typeof node.value === 'string') { return node.value }
  if (node?.type === 'TemplateLiteral' && node.expressions.length === 0) { return node.quasis[0]?.value.cooked }
}

function collectSetupProps (code: string, filename: string, props: Set<string>): boolean {
  let program: any
  try {
    program = parseModule(code, filename).program
  } catch {
    return false
  }
  const localTypes = new Map<string, any>()
  for (const statement of program.body) {
    const inner = statement.type === 'ExportNamedDeclaration' ? statement.declaration : statement
    if (!inner) { continue }
    if (inner.type === 'TSInterfaceDeclaration' && inner.id?.name) {
      localTypes.set(inner.id.name, inner)
    } else if (inner.type === 'TSTypeAliasDeclaration' && inner.id?.name) {
      localTypes.set(inner.id.name, inner.typeAnnotation)
    }
  }

  let uncertain = false
  const visit = (node: any): void => {
    if (!node || typeof node !== 'object' || uncertain) { return }
    if (Array.isArray(node)) {
      for (const item of node) { visit(item) }
      return
    }
    if (node.type === 'CallExpression' && node.callee?.type === 'Identifier') {
      const name = node.callee.name
      if (name === 'defineProps') {
        const typeParam = node.typeArguments?.params?.[0] ?? node.typeParameters?.params?.[0]
        if (typeParam) {
          if (!collectTypePropsNode(typeParam, localTypes, props, new Set())) { uncertain = true }
        } else if (node.arguments?.[0]) {
          if (!collectRuntimePropsNode(node.arguments[0], props)) { uncertain = true }
        } else {
          uncertain = true
        }
        return
      }
      if (name === 'defineModel') {
        const first = node.arguments?.[0]
        if (!first || first.type === 'ObjectExpression') {
          props.add('modelValue')
        } else if (first.type === 'Literal' && typeof first.value === 'string') {
          props.add(camelize(first.value))
        } else {
          uncertain = true
        }
        return
      }
    }
    for (const key of Object.keys(node)) {
      if (key === 'loc' || key === 'start' || key === 'end') { continue }
      visit(node[key])
    }
  }
  visit(program.body)
  return !uncertain
}

function collectRuntimePropsNode (node: any, props: Set<string>): boolean {
  if (!node) { return false }
  if (node.type === 'ArrayExpression') {
    for (const element of node.elements || []) {
      if (!element || element.type !== 'Literal' || typeof element.value !== 'string') { return false }
      props.add(camelize(element.value))
    }
    return true
  }
  if (node.type === 'ObjectExpression') {
    for (const property of node.properties || []) {
      if (property.type === 'SpreadElement' || property.computed) { return false }
      const key = property.key?.name ?? property.key?.value
      if (typeof key !== 'string') { return false }
      props.add(camelize(key))
    }
    return true
  }
  return false
}

function collectTypePropsNode (node: any, localTypes: Map<string, any>, props: Set<string>, seen: Set<string>): boolean {
  if (!node) { return false }
  if (node.type === 'TSTypeLiteral') {
    for (const member of node.members || []) {
      if ((member.type !== 'TSPropertySignature' && member.type !== 'TSMethodSignature') || member.computed) { return false }
      const key = member.key?.name ?? member.key?.value
      if (typeof key !== 'string') { return false }
      props.add(camelize(key))
    }
    return true
  }
  if (node.type === 'TSInterfaceDeclaration') {
    if (node.extends?.length) { return false }
    for (const member of node.body?.body || []) {
      if ((member.type !== 'TSPropertySignature' && member.type !== 'TSMethodSignature') || member.computed) { return false }
      const key = member.key?.name ?? member.key?.value
      if (typeof key !== 'string') { return false }
      props.add(camelize(key))
    }
    return true
  }
  if (node.type === 'TSTypeReference' && node.typeName?.type === 'Identifier') {
    const name = node.typeName.name
    if (seen.has(name)) { return true }
    const target = localTypes.get(name)
    if (!target) { return false }
    seen.add(name)
    return collectTypePropsNode(target, localTypes, props, seen)
  }
  if (node.type === 'TSIntersectionType') {
    return (node.types || []).every((part: any) => collectTypePropsNode(part, localTypes, props, seen))
  }
  if (node.type === 'TSParenthesizedType') {
    return collectTypePropsNode(node.typeAnnotation, localTypes, props, seen)
  }
  return false
}
const SCRIPT_LANG_RE = /\blang=["']?([a-z]+)/i

/** The kind of value each top-level `<script setup>` declaration holds, where it is a function or class. */
function readSetupDeclarations (source: string, file: string): Map<string, string | undefined> {
  const declarations = new Map<string, string | undefined>()
  const match = SCRIPT_SETUP_RE.exec(source)
  if (!match) {
    return declarations
  }
  const lang = SCRIPT_LANG_RE.exec(match[1]!)?.[1] || 'ts'
  let program: ReturnType<typeof parseModule>['program']
  try {
    program = parseModule(match[2]!, `${file}.${lang}`).program
  } catch {
    return declarations
  }
  for (const statement of program.body) {
    const declaration = statement.type === 'ExportNamedDeclaration' ? statement.declaration : statement
    if (!declaration) {
      continue
    }
    if (declaration.type === 'FunctionDeclaration' && declaration.id) {
      declarations.set(declaration.id.name, 'a function')
    } else if (declaration.type === 'ClassDeclaration' && declaration.id) {
      declarations.set(declaration.id.name, 'a class')
    } else if (declaration.type === 'VariableDeclaration' && declaration.kind === 'const') {
      for (const declarator of declaration.declarations) {
        if (declarator.id.type !== 'Identifier' || !declarator.init) {
          continue
        }
        const init = declarator.init
        const value = init.type === 'ArrowFunctionExpression' || init.type === 'FunctionExpression'
          ? 'a function'
          : init.type === 'ClassExpression'
            ? 'a class'
            : init.type === 'NewExpression' ? 'a class instance' : undefined
        if (value) {
          declarations.set(declarator.id.name, value)
        }
      }
    }
  }
  return declarations
}
