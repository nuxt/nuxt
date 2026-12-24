import { pageDiagnostics } from '@nuxt/kit/internal'
import { createRouteTree } from 'vue-router/unplugin'
import type { RouteTree, TreeNode } from 'vue-router/unplugin'

import { linkToAlias } from '../utils.ts'
import { reportScanProblem } from '../core/scan-problems.ts'
import { pageFiles, pageTreeNodes } from './utils.ts'
import type { InputFile, PagesContext, PagesContextOptions } from './utils.ts'
import type { NuxtPage } from 'nuxt/schema'

const DEFAULT_PAGE_EXTENSIONS = ['.js', '.jsx', '.mjs', '.ts', '.tsx', '.vue']
const TRAILING_SLASHES_RE = /\/+$/

/** Legacy Nuxt route names: `users/[id]/index.vue` becomes `users-id`. Groups are left out. */
function getLegacyRouteName (node: TreeNode): string {
  const parts: string[] = []
  for (let current: TreeNode | undefined = node; current?.parent; current = current.parent) {
    const value = current.value
    if (value.isGroup()) { continue }
    parts.unshift(value.isIndex
      ? 'index'
      : value.subSegments.map(part => typeof part === 'string' ? safeDecode(part) : part.paramName).join(''))
  }
  return parts.join('/').replace(INDEX_RE, '').replace(SLASH_RE, '-') || 'index'
}

const INDEX_RE = /\/index$/
const SLASH_RE = /\//g

function safeDecode (text: string): string {
  try {
    return decodeURIComponent(text)
  } catch {
    return text
  }
}

function joinSegments (a: string, b: string): string {
  return a && b ? `${a}/${b}` : a || b
}

/** A page file that can render a route view, see `createPagesContext`. */
interface PageCandidate {
  filePath: string
  /** Index of its pages directory, lower wins. */
  priority: number
  mode: NuxtPage['mode']
  /** Insertion order, the first one wins inside a layer. */
  order: number
}

export function createPagesContext (options: PagesContextOptions = {}): PagesContext {
  // an unchanged tree is emitted from cache, which reports no collisions, so they are kept
  let changed = true
  let collisions: Array<{ file: string, existingFile: string }> = []
  let cached: NuxtPage[] | undefined
  const tree: RouteTree = createRouteTree({
    // Nuxt page names never nest with dots
    pathParser: { dotNesting: false },
    ...options.legacyRouteNames ? { getRouteName: getLegacyRouteName } : {},
    caseSensitive: options.caseSensitive,
    trailingSlash: options.trailingSlash,
  })
  // the most specific root wins
  const roots = (options.roots ?? [])
    .map((dir, priority) => ({ dir: dir.replace(TRAILING_SLASHES_RE, ''), priority }))
    .sort((a, b) => b.dir.length - a.dir.length)
  const extensions = (options.extensions ?? DEFAULT_PAGE_EXTENSIONS).toSorted((a, b) => b.length - a.length)
  const modes = (options.shouldUseServerComponents ? ['server', 'client'] : ['client']) as Array<NonNullable<NuxtPage['mode']>>
  const trackedFiles = new Set<string>()
  /** Files of each route view by route path (e.g. `users/[id]`, `index@aside`), the winner first. */
  const candidates = new Map<string, PageCandidate[]>()
  const routePaths = new Map<string, string>()
  let order = 0

  function addFile (filePath: string) {
    removeFile(filePath)
    trackedFiles.add(filePath)
    const root = roots.find(root => filePath.startsWith(root.dir + '/'))
    if (!root) { return }

    let routePath = filePath.slice(root.dir.length + 1)
    const extension = extensions.find(ext => routePath.endsWith(ext))
    if (extension) { routePath = routePath.slice(0, -extension.length) }
    const mode = modes.find(mode => routePath.endsWith(`.${mode}`))
    if (mode) { routePath = routePath.slice(0, -mode.length - 1) }

    const file: PageCandidate = { filePath, priority: root.priority, mode, order: order++ }
    const files = candidates.get(routePath) ?? []
    const previous = files[0]
    files.push(file)
    files.sort((a, b) => a.priority - b.priority || a.order - b.order)
    candidates.set(routePath, files)
    routePaths.set(filePath, routePath)
    if (files[0] === file) {
      if (previous) { tree.removeChild(previous.filePath) }
      tree.insert(routePath, filePath)
    }
  }

  function removeFile (filePath: string): boolean {
    if (!trackedFiles.delete(filePath)) { return false }
    const routePath = routePaths.get(filePath)
    if (routePath === undefined) { return true }
    routePaths.delete(filePath)
    const files = candidates.get(routePath)!
    const index = files.findIndex(file => file.filePath === filePath)
    files.splice(index, 1)
    if (index === 0) {
      tree.removeChild(filePath)
      if (files[0]) { tree.insert(routePath, files[0].filePath) }
    }
    if (!files.length) { candidates.delete(routePath) }
    return true
  }

  /** The mode of a view when all its files, of every layer, have the same one. */
  function getMode (filePath: string): NuxtPage['mode'] {
    const files = candidates.get(routePaths.get(filePath)!)!
    const found = new Set(files.map(file => file.mode))
    return found.size === 1 ? files[0]!.mode : undefined
  }

  function toPages (node: Pick<TreeNode, 'getChildrenSorted'>, prefix: string, isNested: boolean, pages: NuxtPage[], names: Map<string, string>): NuxtPage[] {
    for (const child of node.getChildrenSorted()) {
      const path = joinSegments(prefix, child.value.pathSegment)
      if (!child.hasComponents) {
        toPages(child, path, isNested, pages, names)
        continue
      }
      const components = child.components
      const file = components.default ?? Object.values(components)[0]!
      const page: NuxtPage = { path: isNested ? path : `/${path}`, file, children: [] }
      pageTreeNodes.set(page, child)
      pageFiles.set(page, { path: page.path, routePaths: Object.fromEntries(Object.values(components).map(file => [file, routePaths.get(file)!])) })

      const groups: string[] = []
      for (let current: TreeNode | undefined = child; current?.parent; current = current.parent) {
        if (current.value.isGroup()) { groups.unshift(current.value.groupName) }
      }
      if (groups.length) { page.meta = { groups } }

      if (Object.keys(components).some(view => view !== 'default')) {
        page.components = { default: file, ...components }
      }

      const mode = components.default && getMode(components.default)
      if (mode) { page.mode = mode }

      toPages(child, '', true, page.children!, names)
      // the index child owns the name
      const name = page.children!.some(c => c.path === '') ? undefined : child.name || undefined
      if (name) {
        const existingFile = names.get(name)
        if (existingFile) { collisions.push({ file, existingFile }) }
        names.set(name, file)
        page.name = name
      }
      pages.push(page)
    }
    return pages
  }

  return {
    emit (report) {
      const recomputed = changed
      if (recomputed) {
        collisions = []
        cached = toPages(tree, '', false, [], new Map())
      }
      changed = false
      if (report || recomputed) {
        for (const { file, existingFile } of collisions) {
          (report ?? reportScanProblem)(`NUXT_B4004\0${file}\0${existingFile}`, [file, existingFile], () => pageDiagnostics.NUXT_B4004({ file: linkToAlias(file), existingFile: linkToAlias(existingFile) }))
        }
      }
      return clonePages(cached!)
    },
    addFile (filePath: string) {
      changed = true
      addFile(filePath)
    },
    removeFile (filePath: string) {
      const removed = removeFile(filePath)
      if (removed) {
        changed = true
      }
      return removed
    },
    rebuild (files: InputFile[]) {
      changed = true
      tree.clear()
      trackedFiles.clear()
      candidates.clear()
      routePaths.clear()
      for (const f of files) {
        addFile(f.path)
      }
    },
    trackedFiles,
  }
}

/** Copy emitted pages so hooks can mutate them without changing the cache. */
function clonePages (pages: NuxtPage[]): NuxtPage[] {
  return pages.map((page) => {
    const clone: NuxtPage = { ...page, children: clonePages(page.children!) }
    if (page.meta) { clone.meta = { ...page.meta, groups: [...page.meta.groups as string[]] } }
    if (page.components) { clone.components = { ...page.components } }
    pageTreeNodes.set(clone, pageTreeNodes.get(page)!)
    pageFiles.set(clone, pageFiles.get(page)!)
    return clone
  })
}
