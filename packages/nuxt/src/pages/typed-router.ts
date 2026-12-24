import { mkdir, writeFile } from 'node:fs/promises'
import { dirname, resolve } from 'pathe'
import type { EditableTreeNode, ParamParserRegistry } from 'vue-router/unplugin'

import { getPageSource, pageSourcesCache } from './utils.ts'
import type { Nuxt, NuxtPage } from 'nuxt/schema'

interface TypedRouterContext {
  resolvePages: () => Promise<NuxtPage[]>
  getParamParsers: () => ParamParserRegistry
}

/** Generate `types/typed-router.d.ts` from the resolved pages with `vue-router/unplugin`. */
export function setupTypedRouter (nuxt: Nuxt, ctx: TypedRouterContext) {
  const declarationFile = resolve(nuxt.options.buildDir, 'types/typed-router.d.ts')
  const pageSources = pageSourcesCache(nuxt)

  /**
   * Adds a page like vue-router adds a page file, relative to the file of its parent. The route
   * path of the parent file is `''` at the root and `undefined` when the parent has no file.
   */
  function addPage (parent: EditableTreeNode, page: NuxtPage, parentRoutePath: string | undefined, added: Set<string>) {
    // the tree has a file once, so a copy of a page is a route with a path
    const source = page.file && !added.has(page.file) ? getPageSource(page.file, pageSources) : undefined
    const routePath = source?.routePath
    const relativePath = routePath !== undefined ? relativeRoutePath(parentRoutePath, routePath) : undefined
    let route: EditableTreeNode
    if (relativePath !== undefined) {
      route = parent.insertFile(relativePath, page.file!)
      // a path set by `definePageMeta` or by a module, like `definePage({ path })`
      added.add(page.file!)
      if (page.path !== source!.path) {
        route.path = page.path
      }
    } else {
      // a page without a file gets its path as component: with `null`, vue-router drops its name from the types
      // @ts-expect-error `page.file` is possibly undefined
      route = parent.insertRoute(page.path, page.file)
      const params = getPageSource(page.file, pageSources)?.node.pathParams.filter(param => param.parser)
      if (params?.length) {
        route.addParams({ path: Object.fromEntries(params.map(param => [param.paramName, param.parser!])) })
      }
    }

    for (const [viewName, file] of Object.entries(page.components || {})) {
      if (viewName === 'default') { continue }
      const viewPath = getPageSource(file, pageSources)?.routePath
      const relativeViewPath = viewPath !== undefined && relativePath !== undefined ? relativeRoutePath(parentRoutePath, viewPath) : undefined
      if (relativeViewPath !== undefined) {
        parent.insertFile(relativeViewPath, file)
      } else {
        route.components.set(viewName, file)
      }
    }
    if (page.meta) {
      route.addToMeta(page.meta)
    }
    if (page.alias) {
      route.addAlias(Array.isArray(page.alias) ? page.alias : [page.alias])
    }
    if (page.params) {
      route.addParams(page.params)
    }
    if (typeof page.props === 'boolean') {
      route.props = page.props
    }

    // Mirror the runtime tree, where a parent with an empty-path index child is
    // unnamed and the index owns the name. An empty string marks the node as unnamed.
    // Using `undefined` would fall back to the auto-generated segment name, which can
    // collide with the index child's name and drop a route from the generated map.
    route.name = page.name || ''

    for (const child of page.children || []) {
      addPage(route, child, relativePath !== undefined ? routePath : undefined, added)
    }
  }

  async function resolvePages () {
    const pages = nuxt.apps.default?.pages || await ctx.resolvePages()
    if (nuxt.apps.default) {
      nuxt.apps.default.pages = pages
    }
    return pages
  }

  let lastContent: string | undefined
  async function writeTypes () {
    const { EditableTreeNode, createRouteTree, generateRouteTypes } = await import('vue-router/unplugin')
    // Nuxt page names never nest with dots
    const tree = createRouteTree({ pathParser: { dotNesting: false } })
    const root = new EditableTreeNode(tree.root)
    const added = new Set<string>()
    for (const page of await resolvePages()) {
      addPage(root, page, '', added)
    }
    const content = generateRouteTypes(tree, {
      root: nuxt.options.rootDir,
      dtsDir: dirname(declarationFile),
      // types `resolver` of `vue-router/auto-resolver` as a dynamic resolver
      resolver: nuxt.options.router.options.resolver,
      // params are typed like the resolver parses them, with the native and custom param parsers
      paramParsers: ctx.getParamParsers(),
    })
    if (content !== lastContent) {
      await mkdir(dirname(declarationFile), { recursive: true })
      await writeFile(declarationFile, content)
      lastContent = content
    }
  }

  nuxt.hook('prepare:types', ({ references }) => {
    references.push({ path: declarationFile })
  })

  if (!nuxt.options.dev && !nuxt.options._prepare && !nuxt.options.typescript.typeCheck) { return }

  // Generate types/typed-router.d.ts once app pages are resolved, and again when they change
  nuxt.hook('app:templatesGenerated', async (_app, _templates, options) => {
    if (!options?.filter || options.filter({ filename: 'routes.mjs' } as any)) {
      await writeTypes()
    }
  })
}

/** Route path of a file relative to the file of its parent, `undefined` if it is not inside it. */
function relativeRoutePath (parentRoutePath: string | undefined, routePath: string): string | undefined {
  if (parentRoutePath === '') { return routePath }
  if (parentRoutePath !== undefined && routePath.startsWith(parentRoutePath + '/')) {
    return routePath.slice(parentRoutePath.length + 1)
  }
}
