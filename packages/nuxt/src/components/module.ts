import { existsSync } from 'node:fs'
import { isAbsolute, join, normalize, relative, resolve } from 'pathe'
import { addBuildPlugin, addImportsSources, addPluginTemplate, addTemplate, addTypeTemplate, addVitePlugin, defineNuxtModule, findPath, getLayerDirectories, isIgnored, resolveAlias } from '@nuxt/kit'
import { addClientBuildState, componentDiagnostics, waitForClientBuild } from '@nuxt/kit/internal'
import { isIslandsV2 } from '../islands-v2/options.ts'

import { resolveModulePath } from 'exsolve'
import picomatch from 'picomatch'
import { withTrailingSlash } from 'ufo'
import { hash } from 'ohash'
import { distDir } from '../dirs.ts'
import { DECLARATION_EXTENSIONS, isDirectorySync, linkToAlias, logger } from '../utils.ts'
import { lazyHydrationMacroPreset } from '../imports/presets.ts'
import { componentNamesTemplate, componentsDeclarationTemplate, componentsIslandsClientTemplate, componentsIslandsCompatTemplate, componentsIslandsTemplate, componentsMetadataTemplate, componentsPluginTemplate, componentsTypeTemplate } from './templates.ts'
import { scanComponents } from './scan.ts'
import { getAppStructureVersion } from '../core/app.ts'
import { createScanProblems } from '../core/scan-problems.ts'
import { vitestCacheKey } from '../core/utils/index.ts'

import { LoaderPlugin } from './plugins/loader.ts'
import { ComponentsChunkPlugin, IslandsTransformPlugin } from './plugins/islands-transform.ts'
import { TransformPlugin } from './plugins/transform.ts'
import { TreeShakeTemplatePlugin } from './plugins/tree-shake.ts'
import { NuxtLinkClientPlugin, NuxtLinkSsrPlugin } from './plugins/nuxt-link-ssr.ts'
import { RenderListPlugin } from './plugins/render-list.ts'
import { ClientComponentStubPlugin } from './plugins/client-component-stub.ts'
import { ComponentNamePlugin } from './plugins/component-names.ts'
import { LazyHydrationTransformPlugin } from './plugins/lazy-hydration-transform.ts'
import { LazyHydrationMacroTransformPlugin } from './plugins/lazy-hydration-macro-transform.ts'
import { ComponentWrapperPlugin } from './plugins/component-wrappers.ts'
import { createComponentResolver } from './compiler-resolver.ts'
import type { ComponentResolver } from './compiler-resolver.ts'
import type { Component, ComponentsDir, ComponentsOptions, Nuxt, NuxtPage } from 'nuxt/schema'

const isPureObjectOrString = (val: unknown): val is object | string => (!Array.isArray(val) && typeof val === 'object') || typeof val === 'string'
const SLASH_SEPARATOR_RE = /[\\/]/
/** Order deeper directories before shallower ones. */
function compareDirByPathLength ({ path: pathA }: { path: string }, { path: pathB }: { path: string }) {
  return pathB.split(SLASH_SEPARATOR_RE).filter(Boolean).length - pathA.split(SLASH_SEPARATOR_RE).filter(Boolean).length
}

const DEFAULT_COMPONENTS_DIRS_RE = /\/components(?:\/(?:global|islands))?$/
const STARTER_DOT_RE = /^\./g

export type getComponentsT = (mode?: 'client' | 'server' | 'all') => Component[]

export default defineNuxtModule<ComponentsOptions>({
  meta: {
    name: 'nuxt:components',
    configKey: 'components',
  },
  defaults: {
    dirs: [],
  },
  async setup (moduleOptions, nuxt) {
    let componentDirs: ComponentsDir[] = []
    const context = {
      components: [] as Component[],
    }

    const getComponents: getComponentsT = (mode) => {
      return (mode && mode !== 'all')
        ? context.components.filter(c => c.mode === mode || c.mode === 'all' || (c.mode === 'server' && !context.components.some(otherComponent => otherComponent.mode !== 'server' && otherComponent.pascalName === c.pascalName)))
        : context.components
    }

    // TODO: remove in Nuxt v5
    if (nuxt.options.experimental.normalizeComponentNames) {
      addBuildPlugin(ComponentNamePlugin({ getComponents }))
    }

    // Resolve dirs
    nuxt.hook('app:resolve', async () => {
      // components/ dirs from all layers
      const allDirs: ComponentsDir[] = []
      const layerCount = nuxt.options._layers.length
      for (const [i, layer] of nuxt.options._layers.entries()) {
        // earlier layers take priority: root > auto-scanned > extends layers
        allDirs.push(...normalizeDirs(layer.config.components, layer.config.srcDir, layerCount - i))
      }

      await nuxt.callHook('components:dirs', allDirs)

      const userComponentDirs: ComponentsDir[] = []
      const libraryComponentDirs: ComponentsDir[] = []

      for (const dir of allDirs) {
        if (!isPureObjectOrString(dir)) {
          continue
        }

        const dirOptions = typeof dir === 'object' ? dir : { path: dir }
        const dirPath = resolveAlias(dirOptions.path)
        const extensions = (dirOptions.extensions || nuxt.options.extensions).map(e => e.replace(STARTER_DOT_RE, ''))
        const _transpile = typeof dirOptions.transpile === 'boolean' ? dirOptions.transpile : 'auto'
        const transpile = _transpile === 'auto' ? dirPath.includes('node_modules') : _transpile
        if (transpile) {
          nuxt.options.build.transpile.push(dirPath)
        }

        const present = isDirectorySync(dirPath)
        if (!present && !DEFAULT_COMPONENTS_DIRS_RE.test(dirOptions.path)) {
          componentDiagnostics.NUXT_B3001({ dirPath: linkToAlias(dirPath, nuxt) })
        }

        const inNodeModules = dirPath.includes('node_modules')

        // Watch external component dirs so newly added components are picked up in
        // dev without a restart. Layer app dirs are already watched, and the
        // builder watchers unconditionally ignore `node_modules`, so paths there
        // cannot be watched regardless of the `watch` option.
        if (nuxt.options.dev && dirOptions.watch !== false && !inNodeModules) {
          const coveredByLayer = getLayerDirectories(nuxt).some(dirs =>
            dirPath === dirs.app.replace(/\/$/, '') || dirPath.startsWith(dirs.app),
          )
          if (!coveredByLayer && !nuxt.options.watch.includes(dirPath)) {
            nuxt.options.watch.push(dirPath)
          }
        }

        const dirs = inNodeModules ? libraryComponentDirs : userComponentDirs

        dirs.push({
          global: moduleOptions.global,
          ...dirOptions,
          path: dirPath,
          extensions,
          pattern: dirOptions.pattern || (extensions.length > 1 ? `**/*.{${extensions.join(',')}}` : `**/*.${extensions[0] || '*'}`),
          ignore: [
            '**/*{M,.m,-m}ixin.{js,ts,jsx,tsx}', // ignore mixins
            `**/*.{${DECLARATION_EXTENSIONS.join(',')},}`, // .d.ts files
            ...(dirOptions.ignore || []),
          ],
          transpile,
        })
      }

      componentDirs = [
        ...userComponentDirs,
        ...libraryComponentDirs,
      ]
    })

    addTemplate(componentsDeclarationTemplate)
    addTypeTemplate(componentsTypeTemplate)
    addPluginTemplate(componentsPluginTemplate)
    addTemplate(componentNamesTemplate)
    addTemplate(componentsIslandsTemplate)
    addTemplate(componentsIslandsClientTemplate)
    addTemplate(componentsIslandsCompatTemplate)

    if (moduleOptions.generateMetadata) {
      addTemplate(componentsMetadataTemplate)
    }

    const resolveRuntimePath = async (path: string) => await findPath(join(distDir, path)) ?? join(distDir, path)
    const serverComponentRuntime = await resolveRuntimePath('components/runtime/server-component')
    addBuildPlugin(TransformPlugin(nuxt, { getComponents, serverComponentRuntime, mode: 'server' }), { server: true, client: false })
    addBuildPlugin(TransformPlugin(nuxt, { getComponents, serverComponentRuntime, mode: 'client' }), { server: false, client: true })

    // Do not prefetch global components chunks
    nuxt.hook('build:manifest', (manifest) => {
      const sourceFiles = new Set<string>()
      for (const c of getComponents()) {
        if (c.global) {
          sourceFiles.add(relative(nuxt.options.srcDir, c.filePath))
        }
      }

      for (const chunk of Object.values(manifest)) {
        if (chunk.isEntry) {
          chunk.dynamicImports = chunk.dynamicImports?.filter(i => !sourceFiles.has(i))
        }
      }
    })

    // Restart dev server when component directories are added/removed
    const restartEvents = new Set(['addDir', 'unlinkDir'])
    nuxt.hook('builder:watch', (event, relativePath) => {
      if (!restartEvents.has(event)) {
        return
      }

      const path = resolve(nuxt.options.srcDir, relativePath)
      if (componentDirs.some(dir => dir.path === path)) {
        logger.info(`Directory \`${linkToAlias(path, nuxt)}/\` ${event === 'addDir' ? 'created' : 'removed'}`)
        return nuxt.callHook('restart')
      }
    })

    const serverPlaceholderPath = await resolveRuntimePath('app/components/server-placeholder')

    let componentsHash: string | undefined
    addVitePlugin({
      ...vitestCacheKey(() => componentsHash ??= hash(context.components)),
      name: 'nuxt:components:vitest-cache-key',
    })

    // Scan components and add to plugin
    const scannedStructureVersions = new WeakMap<Nuxt, number>()
    const problems = createScanProblems(nuxt, 'nuxt:components', 'Components')
    async function resolveComponents () {
      const structureVersion = getAppStructureVersion(nuxt)
      const scan = problems.scan()
      const newComponents = await scanComponents(componentDirs, nuxt.options.srcDir!, scan.report)
      await nuxt.callHook('components:extend', newComponents)
      const modesByName = new Map<string, Set<string | undefined>>()
      for (const component of newComponents) {
        let modes = modesByName.get(component.pascalName)
        if (!modes) {
          modes = new Set()
          modesByName.set(component.pascalName, modes)
        }
        modes.add(component.mode)
      }
      // add server placeholder for .client components server side. issue: #7085
      for (const component of newComponents) {
        if (!(component as any /* untyped internal property */)._scanned && !(component.filePath in nuxt.vfs) && isAbsolute(component.filePath) && !existsSync(component.filePath)) {
          // attempt to resolve component path
          component.filePath = resolveModulePath(resolveAlias(component.filePath), { try: true, extensions: nuxt.options.extensions }) ?? component.filePath
        }
        if (component.mode === 'client' && !modesByName.get(component.pascalName)?.has('server')) {
          newComponents.push({
            ...component,
            _raw: true,
            mode: 'server',
            filePath: serverPlaceholderPath,
            chunkName: 'components/' + component.kebabName,
          })
          modesByName.get(component.pascalName)!.add('server')
        }
        if (component.mode === 'server' && !nuxt.options.ssr && !modesByName.get(component.pascalName)?.has('client')) {
          scan.report(`NUXT_B3002\0${component.pascalName}\0${component.filePath}`, isAbsolute(component.filePath) ? [component.filePath] : [], () => componentDiagnostics.NUXT_B3002({ component: component.pascalName }))
        }
      }
      scan.done()
      context.components = newComponents
      componentsHash = undefined
      scannedStructureVersions.set(nuxt, structureVersion)
    }

    nuxt.hook('app:templates', async (app) => {
      // Component discovery depends only on which files exist, so it can be reused
      // until a file is added or removed.
      if (!nuxt.options.dev || scannedStructureVersions.get(nuxt) !== getAppStructureVersion(nuxt)) {
        await resolveComponents()
      }
      app.components = context.components
    })

    nuxt.hook('prepare:types', ({ tsConfig }) => {
      tsConfig.compilerOptions!.paths ||= {}
      tsConfig.compilerOptions!.paths['#components'] = [resolve(nuxt.options.buildDir, 'components')]
    })

    const compilerComponentResolution = nuxt.options.experimental.compilerComponentResolution

    if (!compilerComponentResolution) {
      addBuildPlugin(TreeShakeTemplatePlugin({ getComponents }), { client: false })
    }
    if (!nuxt.options.dev) {
      addBuildPlugin(NuxtLinkSsrPlugin, { client: false })
      addBuildPlugin(NuxtLinkClientPlugin, { server: false })
    }

    addBuildPlugin(ClientComponentStubPlugin({
      getComponents,
      serverPlaceholderPath,
      alias: nuxt.options.alias,
      dev: nuxt.options.dev,
    }), { client: false })

    const clientDelayedComponentRuntime = await resolveRuntimePath('components/runtime/lazy-hydrated-component')

    const sharedLoaderOptions = {
      getComponents,
      clientDelayedComponentRuntime,
      serverComponentRuntime,
      srcDir: nuxt.options.srcDir,
      transform: typeof nuxt.options.components === 'object' && !Array.isArray(nuxt.options.components) ? nuxt.options.components.transform : undefined,
      experimentalComponentIslands: !!nuxt.options.experimental.componentIslands,
    }

    const componentMatchers = new WeakMap<ComponentsDir, (path: string) => boolean>()
    function isComponentFile (file: string) {
      if (isIgnored(file)) { return false }
      return componentDirs.some((dir) => {
        if (!file.startsWith(withTrailingSlash(dir.path))) { return false }
        let matcher = componentMatchers.get(dir)
        if (!matcher) {
          matcher = picomatch(dir.pattern!, { ignore: dir.ignore, dot: true })
          componentMatchers.set(dir, matcher)
        }
        return matcher(relative(dir.path, file))
      })
    }

    let pendingRefresh: Promise<void> | undefined
    let rerunRefresh = false
    const refreshedEvents = new Map<string, Promise<void>>()
    /** Rescan components after a component file is added or removed, deduping concurrent requests. */
    function refreshComponents (file: string, timestamp: number) {
      if (!isComponentFile(file)) { return }
      // each environment reports the same file event with the same timestamp
      const event = `${timestamp}:${file}`
      const refreshed = refreshedEvents.get(event)
      if (refreshed) { return refreshed }
      if (pendingRefresh) {
        rerunRefresh = true
      } else {
        refreshedEvents.clear()
        pendingRefresh = (async () => {
          do {
            rerunRefresh = false
            await resolveComponents()
          } while (rerunRefresh)
        })().finally(() => { pendingRefresh = undefined })
      }
      refreshedEvents.set(event, pendingRefresh)
      return pendingRefresh
    }

    addBuildPlugin(LoaderPlugin({ ...sharedLoaderOptions, mode: 'client', refreshComponents: nuxt.options.dev ? refreshComponents : undefined }), { server: false })
    addBuildPlugin(LoaderPlugin({ ...sharedLoaderOptions, mode: 'server', refreshComponents: nuxt.options.dev ? refreshComponents : undefined }), { client: false })

    if (compilerComponentResolution) {
      const resolver = createComponentResolver({
        getComponents,
        rootDir: nuxt.options.rootDir,
        serverPlaceholderPath,
        lazyHydration: nuxt.options.experimental.lazyHydration,
        experimentalComponentIslands: sharedLoaderOptions.experimentalComponentIslands,
        transform: sharedLoaderOptions.transform,
        trackResolutions: nuxt.options.dev,
      })
      nuxt.hook('modules:done', () => addTemplateNodeTransform(nuxt, resolver))
      addBuildPlugin(TreeShakeTemplatePlugin({ getComponents, getPrunedBindings: file => resolver.prunedBindings.get(file) }), { client: false })

      const wrapperOptions = {
        resolver,
        srcDir: nuxt.options.srcDir,
        serverComponentRuntime,
        clientDelayedComponentRuntime,
        refreshComponents: nuxt.options.dev ? refreshComponents : undefined,
      }
      addBuildPlugin(ComponentWrapperPlugin({ ...wrapperOptions, mode: 'client' }), { server: false })
      addBuildPlugin(ComponentWrapperPlugin({ ...wrapperOptions, mode: 'server' }), { client: false })
    }

    if (nuxt.options.experimental.lazyHydration) {
      if (!compilerComponentResolution) {
        addBuildPlugin(LazyHydrationTransformPlugin({
          ...sharedLoaderOptions,
        }), { prepend: true })
      }

      addBuildPlugin(LazyHydrationMacroTransformPlugin({
        ...sharedLoaderOptions,
        alias: nuxt.options.alias,
      }))

      addImportsSources(lazyHydrationMacroPreset)
    }

    if (nuxt.options.experimental.componentIslands) {
      const islandsV2 = isIslandsV2(nuxt.options)
      const selectiveClient = !islandsV2 && typeof nuxt.options.experimental.componentIslands === 'object' && nuxt.options.experimental.componentIslands.selectiveClient

      addVitePlugin({
        name: 'nuxt-server-component-hmr',
        handleHotUpdate (ctx) {
          const components = getComponents()
          const filePath = normalize(ctx.file)
          const comp = components.find(c => c.filePath === filePath)
          if (comp?.mode === 'server') {
            ctx.server.ws.send({
              event: `nuxt-server-component:${comp.pascalName}`,
              type: 'custom',
            })
          }
        },
      }, { server: false })

      function getServerPages (): string[] {
        const paths: string[] = []
        function visit (pages: NuxtPage[]) {
          for (const page of pages) {
            if (page.mode === 'server' && page.file) {
              paths.push(normalize(page.file))
            }
            if (page.children?.length) { visit(page.children) }
          }
        }
        for (const app of Object.values(nuxt.apps)) {
          if (app.pages) { visit(app.pages) }
        }
        return paths
      }

      // Islands v2 carries no slot or `nuxt-client` rewrites.
      if (!islandsV2) {
        addBuildPlugin(IslandsTransformPlugin({ getComponents, getServerPages, selectiveClient, nuxt }), { client: false, prepend: true })
      }
      addBuildPlugin(RenderListPlugin(), { client: false })

      if (selectiveClient && nuxt.options.builder === '@nuxt/vite-builder') {
        const paths = new Map<string, string>()
        addClientBuildState<Array<[string, string]>>('components-chunk', {
          save: () => [...paths],
          restore: (entries) => {
            paths.clear()
            for (const [name, path] of entries) { paths.set(name, path) }
          },
        }, nuxt)
        addVitePlugin(() => ComponentsChunkPlugin({ dev: nuxt.options.dev, getComponents, paths, waitForClientBuild: () => waitForClientBuild(nuxt) }))
      } else {
        addTemplate({
          filename: 'component-chunk.mjs',
          dependsOn: [],
          getContents: () => `export default {}`,
        })
      }
    }
  },
})

/** Flatten the shapes `components` accepts in a layer config into directories resolved against `cwd`. */
function normalizeDirs (dir: undefined | boolean | Partial<ComponentsOptions> | ComponentsOptions['dirs'] | ComponentsOptions['dirs'][number], cwd: string, priority = 0): ComponentsDir[] {
  if (Array.isArray(dir)) {
    return dir.flatMap(dir => normalizeDirs(dir, cwd, priority)).sort(compareDirByPathLength)
  }
  if (dir === true || dir === undefined) {
    return [
      { priority, path: resolve(cwd, 'components/islands'), island: true },
      { priority, path: resolve(cwd, 'components/global'), global: true },
      { priority, path: resolve(cwd, 'components') },
    ]
  }
  if (typeof dir === 'string') {
    return [{ priority, path: resolve(cwd, resolveAlias(dir)) }]
  }
  if (!dir) {
    return []
  }

  const normalizedDirs: ComponentsDir[] = []
  for (const d of ('path' in dir ? [dir] : dir.dirs || [])) {
    const normalizedDir = typeof d === 'string' ? { path: d } : d
    if (!normalizedDir.path) {
      continue
    }
    normalizedDirs.push({
      priority,
      ...normalizedDir,
      path: resolve(cwd, resolveAlias(normalizedDir.path)),
    })
  }

  return normalizedDirs.sort(compareDirByPathLength)
}

function addTemplateNodeTransform (nuxt: Nuxt, resolver: ComponentResolver) {
  const vite = nuxt.options.vite.vue ||= {}
  vite.template ||= {}
  vite.template.compilerOptions = withNodeTransform(vite.template.compilerOptions, resolver)

  const vueLoader = nuxt.options.webpack.loaders.vue
  vueLoader.compilerOptions = withNodeTransform(vueLoader.compilerOptions, resolver)

  const rsbuildLoader = (nuxt.options.rsbuild.vue ||= {}).vueLoaderOptions ||= {}
  rsbuildLoader.compilerOptions = withNodeTransform(rsbuildLoader.compilerOptions, resolver)
}

function withNodeTransform<T extends { nodeTransforms?: unknown[] }> (compilerOptions: T | undefined, resolver: ComponentResolver): T {
  return {
    ...compilerOptions,
    nodeTransforms: [...compilerOptions?.nodeTransforms || [], resolver.nodeTransform],
  } as T
}
