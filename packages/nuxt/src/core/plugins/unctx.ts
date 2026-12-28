import type { Transformer, TransformerOptions } from 'unctx/transform'
import { createTransformer, getTransformFilter } from 'unctx/transform'
import { createUnplugin } from 'unplugin'
import { walk } from 'oxc-walker'
import escapeRE from 'escape-string-regexp'

import { JS_ID_RE, VUE_SCRIPT_TEMPLATE_ID_FILTER } from '../utils/index.ts'
import { parseModule } from '../utils/parse.ts'

const TRANSFORM_MARKER = '/* _processed_nuxt_unctx_transform */\n'
const TRANSFORM_MARKER_RE = /^\/\* _processed_nuxt_unctx_transform \*\/\n/
const AWAIT_RE = /(?<![\w$])await(?![\w$])/
const ASYNC_FN_EXPR_RE = /(?<![\w$.])async\s*(?:\/[/*]|[<([]|function\b|[\p{ID_Start}$_][\p{ID_Continue}$]*\s*(?:=>|\/[/*]))/u

interface UnctxTransformPluginOptions {
  sourcemap?: boolean
  transformerOptions: TransformerOptions
}

function getCalleeName (node: any): string {
  if (node.type === 'Identifier') { return node.name }
  if (node.type === 'MemberExpression') { return getCalleeName(node.property) }
  return ''
}

function isAsyncFn (node: any): boolean {
  return !!node && (node.type === 'ArrowFunctionExpression' || node.type === 'FunctionExpression') && !!node.async
}

function hasAsyncTargetCall (
  program: any,
  asyncFunctions: Set<string>,
  objectDefinitions: Map<string, Set<string>>,
): boolean {
  let found = false
  walk(program, {
    enter (node: any) {
      if (found) {
        this.skip()
        return
      }
      if (node.type !== 'CallExpression') {
        return
      }
      const fnName = getCalleeName(node.callee)
      if (asyncFunctions.has(fnName)) {
        for (const arg of node.arguments) {
          if (isAsyncFn(arg)) {
            found = true
            this.skip()
            return
          }
        }
      }
      const objProps = objectDefinitions.get(fnName)
      if (objProps) {
        for (const arg of node.arguments) {
          if (arg.type !== 'ObjectExpression') { continue }
          for (const prop of arg.properties) {
            if (prop.type === 'Property' && prop.key.type === 'Identifier' && objProps.has(prop.key.name) && isAsyncFn(prop.value)) {
              found = true
              this.skip()
              return
            }
          }
        }
      }
    },
  })
  return found
}

export const UnctxTransformPlugin = (options: UnctxTransformPluginOptions) => createUnplugin(() => {
  let transformer: Promise<Transformer> | undefined
  const filter = getTransformFilter(options.transformerOptions)
  const asyncFunctions = new Set(options.transformerOptions.asyncFunctions ?? ['withAsyncContext'])
  const objectDefinitions = new Map(
    Object.entries(options.transformerOptions.objectDefinitions ?? {}).map(([k, v]) => [k, new Set(v)]),
  )
  const objectDefinitionMatchers = [...objectDefinitions.entries()].map(([fnName, props]) => ({
    fnName,
    methodRE: new RegExp(`(?<![\\w$.])async\\s+(?:${[...props].map(p => escapeRE(p)).join('|')})\\s*(?:<|\\(|\\/[/*])`),
  }))

  function hasAsyncCandidate (code: string): boolean {
    if (ASYNC_FN_EXPR_RE.test(code) || code.includes('\\u')) {
      return true
    }
    for (let i = 0; i < objectDefinitionMatchers.length; i++) {
      const { fnName, methodRE } = objectDefinitionMatchers[i]!
      if (code.includes(fnName) && methodRE.test(code)) {
        return true
      }
    }
    return false
  }

  return {
    name: 'unctx:transform',
    enforce: 'post',
    transform: {
      filter: {
        id: { include: [...VUE_SCRIPT_TEMPLATE_ID_FILTER, JS_ID_RE] },
        code: {
          include: filter.code,
          exclude: TRANSFORM_MARKER_RE,
        },
      },
      async handler (code, id) {
        if (!AWAIT_RE.test(code) || !filter.code.test(code) || !hasAsyncCandidate(code)) {
          return
        }
        const parsed = parseModule(code, id || 'file.ts')
        if (parsed.errors.length === 0 && !hasAsyncTargetCall(parsed.program, asyncFunctions, objectDefinitions)) {
          return
        }
        const { shouldTransform, transform } = await (transformer ??= createTransformer(options.transformerOptions))
        // TODO: needed for webpack - update transform in unctx/unplugin?
        if (!shouldTransform(code)) { return }
        const result = transform(code)
        if (result) {
          result.magicString.prepend(TRANSFORM_MARKER)
          const env = (this as { environment?: { config?: { build?: { sourcemap?: unknown } } } } | undefined)?.environment
          const needsSourcemap = env ? Boolean(env.config?.build?.sourcemap) : Boolean(options.sourcemap)
          return {
            code: result.magicString.toString(),
            map: needsSourcemap
              ? result.magicString.generateMap({ hires: true })
              : undefined,
          }
        }
      },
    },
  }
})
