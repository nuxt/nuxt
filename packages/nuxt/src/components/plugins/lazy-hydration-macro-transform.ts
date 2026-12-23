import { createUnplugin } from 'unplugin'
import { dirname, relative, resolve } from 'pathe'
import { resolveAlias } from 'pathe/utils'
import { generateTransform, rolldownString } from 'rolldown-string'
import { genImport } from 'knitwork'
import { JS_ID_RE, VUE_SCRIPT_TEMPLATE_ID_FILTER, parseModuleId } from '../../core/utils/index.ts'
import type { ComponentsOptions } from 'nuxt/schema'
import { parseAndWalk } from 'oxc-walker'
import type { ESTree } from 'rolldown/utils'
import { HYDRATION_STRATEGIES, lazyHydrationFactory } from '../utils.ts'

interface LoaderOptions {
  srcDir: string
  transform?: ComponentsOptions['transform']
  clientDelayedComponentRuntime: string
  alias: Record<string, string>
}

const LAZY_HYDRATION_MACRO_RE = /\bdefineLazyHydrationComponent\s*\(/
const RELATIVE_PATH_RE = /^\.\.?\//

const HYDRATION_TO_FACTORY = new Map<string, string>(HYDRATION_STRATEGIES.map(strategy => [strategy[0]!.toLowerCase() + strategy.slice(1), lazyHydrationFactory(strategy)]))

export const LazyHydrationMacroTransformPlugin = (options: LoaderOptions) => createUnplugin(() => {
  const exclude = options.transform?.exclude || []
  const include = options.transform?.include || []

  return {
    name: 'nuxt:lazy-hydration-macro',
    enforce: 'post',
    transform: {
      filter: {
        id: {
          include: [...include, ...VUE_SCRIPT_TEMPLATE_ID_FILTER, JS_ID_RE],
          exclude,
        },
        code: {
          include: LAZY_HYDRATION_MACRO_RE,
        },
      },
      handler (code, id, meta?: unknown) {
        const s = rolldownString(code, id, meta)
        const names = new Set<string>()
        type Edit = { start: number, end: number, replacement: string }
        const edits: Edit[] = []

        parseAndWalk(code, id, (node, parent) => {
          if (node.type !== 'CallExpression') { return }
          if (node.callee?.type !== 'Identifier') { return }
          if (node.callee.name !== 'defineLazyHydrationComponent') { return }

          if (parent?.type !== 'VariableDeclarator') { return }
          if (parent.id.type !== 'Identifier') { return }

          if (node.arguments.length < 2) { return }
          const [strategyArgument, loaderArgument] = node.arguments

          if (!isStringLiteral(strategyArgument)) { return }
          const strategy: string = strategyArgument.value

          const functionName = HYDRATION_TO_FACTORY.get(strategy)
          if (!functionName) { return }

          if (loaderArgument?.type !== 'ArrowFunctionExpression') { return }

          const { importExpression, importLiteral } = findImportExpression(loaderArgument.body)
          if (!importExpression || !isStringLiteral(importLiteral)) { return }

          const rawPath = importLiteral.value
          // a relative import is resolved from the importing module, not from the process cwd
          const filePath = RELATIVE_PATH_RE.test(rawPath)
            ? resolve(dirname(parseModuleId(id).pathname), rawPath)
            : resolveAlias(rawPath, options.alias || {})
          const relativePath = relative(options.srcDir, filePath)

          const originalLoader = code.slice(loaderArgument.start, loaderArgument.end)
          const replacement = `__${functionName}(${JSON.stringify(relativePath)}, ${originalLoader})`

          edits.push({ start: node.start, end: node.end, replacement })
          names.add(functionName)
        })

        for (const edit of edits) {
          s.overwrite(edit.start, edit.end, edit.replacement)
        }

        if (names.size) {
          const imports = genImport(options.clientDelayedComponentRuntime, [...names].map(name => ({ name, as: `__${name}` })))
          s.prepend(imports)
        }

        return generateTransform(s, id)
      },
    },
  }
})

function isStringLiteral (node: ESTree.Argument | undefined): node is ESTree.StringLiteral {
  return !!node && node.type === 'Literal' && typeof node.value === 'string'
}

function findImportExpression (node: ESTree.Expression | ESTree.FunctionBody): { importExpression?: ESTree.ImportExpression, importLiteral?: ESTree.Expression } {
  if (node.type === 'ImportExpression') {
    return { importExpression: node, importLiteral: node.source }
  }
  if (node.type === 'BlockStatement') {
    const returnStmt = node.body.find(stmt => stmt.type === 'ReturnStatement')
    if (returnStmt && returnStmt.argument) {
      return findImportExpression(returnStmt.argument)
    }
    return {}
  }
  if (node.type === 'ParenthesizedExpression') {
    return findImportExpression(node.expression)
  }
  if (node.type === 'AwaitExpression') {
    return findImportExpression(node.argument)
  }
  if (node.type === 'ConditionalExpression') {
    return findImportExpression(node.consequent) || findImportExpression(node.alternate)
  }
  if (node.type === 'MemberExpression') {
    return findImportExpression(node.object)
  }
  if (node.type === 'CallExpression') {
    return findImportExpression(node.callee)
  }
  return {}
}
