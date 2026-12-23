import { generateTransform, rolldownString } from 'rolldown-string'
import { createUnplugin } from 'unplugin'
import { walk } from 'oxc-walker'
import escapeStringRegexp from 'escape-string-regexp'
import { genImport } from 'knitwork'
import { VUE_PACKAGE_NAMES } from '@nuxt/kit/internal'

import { JS_ID_RE, VUE_NON_SCRIPT_BLOCK_RE, VUE_SCRIPT_ID_FILTER } from '../utils/index.ts'
import { parseModule, parseWithScope } from '../utils/parse.ts'

function patternBindsCandidate (pattern: any, candidates: Set<string>): boolean {
  if (!pattern) { return false }
  switch (pattern.type) {
    case 'Identifier':
      return candidates.has(pattern.name)
    case 'ObjectPattern':
      for (const prop of pattern.properties) {
        if (patternBindsCandidate(prop.type === 'Property' ? prop.value : prop.argument, candidates)) {
          return true
        }
      }
      return false
    case 'ArrayPattern':
      for (const elem of pattern.elements) {
        if (elem && patternBindsCandidate(elem, candidates)) {
          return true
        }
      }
      return false
    case 'AssignmentPattern':
      return patternBindsCandidate(pattern.left, candidates)
    case 'RestElement':
      return patternBindsCandidate(pattern.argument, candidates)
    default:
      return false
  }
}

type ImportPath = string

const VUE_RUNTIME_RE = new RegExp(String.raw`[\\/]node_modules[\\/](?:${VUE_PACKAGE_NAMES.map(name => name.replace('/', String.raw`[\\/]`)).join('|')})[\\/]`)

interface TreeShakeComposablesPluginOptions {
  composables: Record<ImportPath, string[]>
  /** Composables to replace with a call to the same export from the given module, without the first argument. */
  stubs?: Record<string, ImportPath>
  /** Auto-imports keyed by local name, so auto-imports from a subpath of a configured import path are tree-shaken too. */
  getAutoImports?: () => Promise<Map<string, { name: string, from: string }>> | undefined
}

export const TreeShakeComposablesPlugin = (options: TreeShakeComposablesPluginOptions) => createUnplugin(() => {
  // Create a fast lookup for all composable names
  const allComposableNames = new Set(Object.values(options.composables).flat())

  if (!allComposableNames.size) {
    return []
  }

  function isAllowedImport (importPath: string, importedName: string, autoImports?: Map<string, { name: string, from: string }>) {
    if (importPath === '#imports') {
      return allComposableNames.has(importedName)
    }
    if (options.composables[importPath]?.includes(importedName)) {
      return true
    }
    const autoImport = autoImports?.get(importedName)
    if (autoImport?.name !== importedName || autoImport.from !== importPath) {
      return false
    }
    for (const path in options.composables) {
      if (importPath.startsWith(path + '/') && options.composables[path]!.includes(importedName)) {
        return true
      }
    }
    return false
  }

  return {
    name: 'nuxt:tree-shake-composables:transform',
    enforce: 'post',
    transform: {
      filter: {
        id: {
          include: [...VUE_SCRIPT_ID_FILTER, JS_ID_RE],
          exclude: [VUE_NON_SCRIPT_BLOCK_RE, VUE_RUNTIME_RE],
        },
        code: { include: new RegExp(`\\b(?:${[...allComposableNames].map(r => escapeStringRegexp(r)).join('|')})\\b`) },
      },
      async handler (code, id, meta?: unknown) {
        const parsed = parseModule(code, id)
        const { program, module } = parsed

        let candidateNames: Set<string> = allComposableNames
        const topImports = new Map<string, { importPath: string, importedName: string }>()
        for (const imp of module.staticImports) {
          const importPath = imp.moduleRequest.value
          for (const entry of imp.entries) {
            if (entry.isType) { continue }
            const localName = entry.localName.value
            const importedName = entry.importName.kind === 'Name' && entry.importName.name
              ? entry.importName.name
              : localName
            if (allComposableNames.has(importedName) || allComposableNames.has(localName)) {
              topImports.set(localName, { importPath, importedName })
              if (allComposableNames.has(importedName) && localName !== importedName) {
                if (candidateNames === allComposableNames) {
                  candidateNames = new Set(allComposableNames)
                }
                candidateNames.add(localName)
              }
            }
          }
        }

        let hasLocalShadow = false
        const candidateCalls: any[] = []
        walk(program, {
          enter (node: any) {
            if (hasLocalShadow) {
              this.skip()
              return
            }
            switch (node.type) {
              case 'CallExpression':
                if (node.callee.type === 'Identifier' && candidateNames.has(node.callee.name)) {
                  candidateCalls.push(node)
                }
                break
              case 'VariableDeclarator':
                if (patternBindsCandidate(node.id, candidateNames)) {
                  hasLocalShadow = true
                }
                break
              case 'FunctionDeclaration':
              case 'FunctionExpression':
              case 'ArrowFunctionExpression':
                if (node.id && candidateNames.has(node.id.name)) {
                  hasLocalShadow = true
                } else if (node.params) {
                  for (const param of node.params) {
                    if (patternBindsCandidate(param, candidateNames)) {
                      hasLocalShadow = true
                      break
                    }
                  }
                }
                break
              case 'ClassDeclaration':
              case 'ClassExpression':
                if (node.id && candidateNames.has(node.id.name)) {
                  hasLocalShadow = true
                }
                break
              case 'CatchClause':
                if (node.param && patternBindsCandidate(node.param, candidateNames)) {
                  hasLocalShadow = true
                }
                break
              case 'TSModuleDeclaration':
              case 'TSImportEqualsDeclaration':
                if (node.id?.type === 'Identifier' && candidateNames.has(node.id.name)) {
                  hasLocalShadow = true
                }
                break
            }
          },
        })

        if (!hasLocalShadow && candidateCalls.length === 0) {
          return
        }

        const autoImports = await options.getAutoImports?.()
        const s = rolldownString(code, id, meta)
        const stubImports = new Map<string, string>()

        const rewriteCall = (node: any, functionName: string, composableName: string) => {
          const stub = options.stubs?.[composableName]
          if (stub) {
            const local = `__nuxt_stub_${composableName}`
            stubImports.set(local, genImport(stub, [{ name: composableName, as: local }]))
            const rest = node.arguments.slice(1)
            const args = rest.length ? code.slice(rest[0]!.start, rest.at(-1)!.end) : ''
            s.overwrite(node.start, node.end, `${local}(${args})`)
            return
          }
          // TODO: validate function name against actual auto-imports registry
          s.overwrite(node.start, node.end, ` false && /*@__PURE__*/ ${functionName}${code.slice(node.callee.end, node.end)}`)
        }

        if (!hasLocalShadow) {
          let skipUntil = -1
          for (const node of candidateCalls) {
            if (node.start < skipUntil) {
              continue
            }
            const functionName = node.callee.name
            const imp = topImports.get(functionName)
            let composableName = functionName
            if (imp) {
              composableName = imp.importedName
              if (!isAllowedImport(imp.importPath, imp.importedName, autoImports)) {
                continue
              }
            } else if (!allComposableNames.has(functionName)) {
              continue
            }
            rewriteCall(node, functionName, composableName)
            skipUntil = node.end
          }
        } else {
          const { scopeTracker } = parseWithScope(code, id, undefined, parsed)
          walk(program, {
            scopeTracker,
            enter (node) {
              if (node.type !== 'CallExpression' || node.callee.type !== 'Identifier') {
                return
              }

              const functionName = node.callee.name
              if (!candidateNames.has(functionName)) {
                return
              }
              const scopeTrackerNode = scopeTracker.getDeclaration(functionName)
              let composableName = functionName

              if (scopeTrackerNode) {
              // don't tree-shake if there's a local declaration
                if (scopeTrackerNode.type !== 'Import') {
                  return
                }

                if (scopeTrackerNode.importNode.type !== 'ImportDeclaration') {
                  return
                }

                // check if import is from an allowed source and composable
                const importPath = scopeTrackerNode.importNode.source.value

                const importSpecifier = scopeTrackerNode.node
                const importedName = importSpecifier.type === 'ImportSpecifier' && importSpecifier.imported.type === 'Identifier'
                  ? importSpecifier.imported.name
                  : importSpecifier.local.name
                composableName = importedName

                if (!isAllowedImport(importPath, importedName, autoImports)) {
                  return
                }
              }

              if (!scopeTrackerNode && !allComposableNames.has(functionName)) {
                return
              }

              rewriteCall(node, functionName, composableName)
              this.skip()
            },
          })
        }

        if (stubImports.size) {
          s.prepend([...stubImports.values(), ''].join('\n'))
        }

        return generateTransform(s, id)
      },
    },
  }
})
