import { resolve } from 'pathe'
import type { EditableTreeNode, Options as TypedRouterOptions } from 'vue-router/unplugin'

import { pageFiles } from './utils.ts'
import type { Nuxt, NuxtPage } from 'nuxt/schema'

interface TypedRouterContext {
  resolvePages: () => Promise<NuxtPage[]>
}

/** Generate `types/typed-router.d.ts` from the resolved pages with `vue-router/unplugin`. */
export async function setupTypedRouter (nuxt: Nuxt, ctx: TypedRouterContext) {
  const declarationFile = resolve(nuxt.options.buildDir, 'types/typed-router.d.ts')

  /**
   * Adds a page like vue-router adds a page file, relative to the file of its parent. The route
   * path of the parent file is `''` at the root and `undefined` when the parent has no file.
   */
  function addPage (parent: EditableTreeNode, page: NuxtPage, parentRoutePath: string | undefined) {
    const files = pageFiles.get(page)
    const routePath = page.file ? files?.routePaths[page.file] : undefined
    const relativePath = routePath !== undefined ? relativeRoutePath(parentRoutePath, routePath) : undefined
    let route: EditableTreeNode
    if (relativePath !== undefined) {
      route = parent.insertFile(relativePath, page.file!)
      // a path set by `definePageMeta` or by a module, like `definePage({ path })`
      if (page.path !== files!.path) {
        route.path = page.path
      }
    } else {
      // a page without a file gets its path as component: with `null`, vue-router drops its name from the types
      // @ts-expect-error `page.file` is possibly undefined
      route = parent.insertRoute(page.path, page.file)
    }

    for (const [viewName, file] of Object.entries(page.components || {})) {
      if (viewName === 'default') { continue }
      const viewPath = files?.routePaths[file]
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

    // Mirror the runtime tree, where a parent with an empty-path index child is
    // unnamed and the index owns the name. An empty string marks the node as unnamed.
    // Using `undefined` would fall back to the auto-generated segment name, which can
    // collide with the index child's name and drop a route from the generated map.
    route.name = page.name || ''

    // TODO: implement redirect support
    for (const child of page.children || []) {
      addPage(route, child, relativePath !== undefined ? routePath : undefined)
    }
  }

  const typedRouterOptions: TypedRouterOptions = {
    root: nuxt.options.rootDir,
    routesFolder: [],
    dts: declarationFile,
    // Nuxt page names never nest with dots
    pathParser: { dotNesting: false },
    // types `resolver` of `vue-router/auto-resolver` as a dynamic resolver
    resolver: nuxt.options.router.options.resolver,
    logs: nuxt.options.debug && nuxt.options.debug.router,
    // params are typed like the experimental resolver parses them, with the native param parsers
    experimental: { paramParsers: { dir: [] } },
    async beforeWriteFiles (rootPage) {
      for (const child of rootPage.children) {
        child.delete()
      }
      const pages = nuxt.apps.default?.pages || await ctx.resolvePages()
      if (nuxt.apps.default) {
        nuxt.apps.default.pages = pages
      }
      for (const page of pages) {
        addPage(rootPage, page, '')
      }
    },
  }

  nuxt.hook('prepare:types', ({ references }) => {
    references.push({ path: declarationFile })
  })

  if (!nuxt.options.dev && !nuxt.options._prepare && !nuxt.options.typescript.typeCheck) { return }

  const { createRoutesContext, resolveOptions } = await import('vue-router/unplugin')
  const context = createRoutesContext(resolveOptions(typedRouterOptions))

  // Generate types/typed-router.d.ts once app pages are resolved, and again when they change
  nuxt.hook('app:templatesGenerated', async (_app, _templates, options) => {
    if (!options?.filter || options.filter({ filename: 'routes.mjs' } as any)) {
      // Nuxt watches pages itself; a vue-router watcher would turn later scans into no-ops
      await context.scanPages(false)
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
