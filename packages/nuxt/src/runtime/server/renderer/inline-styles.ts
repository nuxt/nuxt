import type { Style } from 'unhead/types'
import { getSSRStyleDeps, getSSRStyles } from './build-files'

export async function renderInlineStyles (usedModules: Set<string> | string[]): Promise<Style[]> {
  const [, styles] = await renderSplitInlineStyles(usedModules, [])
  return styles
}

type StyleLoader = () => Promise<string[]>

const loadedStyles = new WeakMap<StyleLoader, string[]>()

function loadStyles (loader: StyleLoader): string[] | Promise<string[]> {
  if (import.meta.dev) {
    return loader()
  }
  return loadedStyles.get(loader) ?? loader().then((styles) => {
    loadedStyles.set(loader, styles)
    return styles
  })
}

export async function renderSplitInlineStyles (usedModules: Set<string> | string[], entryModules: string[]): Promise<[entry: Style[], rest: Style[]]> {
  const [styleMap, styleDeps] = await Promise.all([getSSRStyles(), getSSRStyleDeps()])
  const entry = new Set(entryModules)
  const used = usedModules instanceof Set ? usedModules : new Set(usedModules)
  const ordered: string[] = []
  const visited = new Set<string>()
  const stack: Array<[mod: string, expanded: boolean]> = []
  for (const root of used) {
    if (visited.has(root)) { continue }
    stack.push([root, false])
    while (stack.length) {
      const [mod, expanded] = stack.pop()!
      if (expanded) {
        if (used.has(mod) && Object.hasOwn(styleMap, mod) && styleMap[mod]) {
          ordered.push(mod)
        }
        continue
      }
      if (visited.has(mod)) { continue }
      visited.add(mod)
      stack.push([mod, true])
      const deps = Object.hasOwn(styleDeps, mod) ? styleDeps[mod] : undefined
      if (deps) {
        for (let i = deps.length - 1; i >= 0; i--) {
          const dep = deps[i]!
          if (!visited.has(dep)) {
            stack.push([dep, false])
          }
        }
      }
    }
  }
  const pending: Array<[isEntry: boolean, styles: string[]] | Promise<[isEntry: boolean, styles: string[]]>> = []
  for (const mod of ordered) {
    const styles = loadStyles(styleMap[mod]!)
    pending.push(Array.isArray(styles) ? [entry.has(mod), styles] : styles.then(styles => [entry.has(mod), styles]))
  }
  const results = await Promise.all(pending)
  const entryStyles = new Set(results.flatMap(([isEntry, styles]) => isEntry ? styles : []))
  const restStyles = new Set(results.flatMap(([isEntry, styles]) => isEntry ? [] : styles.filter(style => !entryStyles.has(style))))
  return [toStyles(entryStyles), toStyles(restStyles)]
}

function toStyles (styles: Set<string>): Style[] {
  return Array.from(styles).map(style => ({ innerHTML: style }))
}
