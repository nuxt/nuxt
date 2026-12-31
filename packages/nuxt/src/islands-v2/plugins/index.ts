import { existsSync } from 'node:fs'
import { readFile } from 'node:fs/promises'
import { dirname, isAbsolute, normalize, relative, resolve } from 'pathe'
import { type NativeBuildContext, type UnpluginBuildContext, type UnpluginOptions, createUnplugin } from 'unplugin'
import type { Plugin } from 'vite'
import type { Options as VuePluginOptions } from '@vitejs/plugin-vue'
import type { Component, Nuxt, NuxtPage } from '@nuxt/schema'
import { addBuildPlugin, addTemplate, getLayerDirectories, resolveAlias, resolvePath, runWithNuxtContext, updateTemplates } from '@nuxt/kit'
import { addClientBuildState, bundlerDiagnostics, waitForClientBuild } from '@nuxt/kit/internal'
import { parseModule } from '../../core/utils/parse.ts'
import { hashChunkRef, toChunkRef } from './compiler/paths.ts'
import { createSsrLoadClientTransform } from './compiler/ssr-load-client.ts'
import { ssrSlotFallbackTransform } from './compiler/ssr-slot-fallback.ts'
import { IslandsSsrRuntimeImportPlugin, SSR_RUNTIME_MODULE } from './compiler/ssr-runtime-import.ts'
import { ssrVNodeBranchTransform } from './compiler/ssr-vnode-branch.ts'
import { type IslandsV2Registry, genUniversalManifest, islandsV2ManifestPlugin, pruneTargets } from './manifest.ts'
import { type ComponentIndex, canonicalPath, collectSfcFiles, createCanonicalPathCache, indexComponents, scanClientTargets, scanSfcSource } from './scan.ts'
import { islandsV2ScanPlugin } from './scan-plugin.ts'
import { DEVICE_PREFIX_RE, type ServerOnlyFiles, canonicalize, deviceRefusal, idPaths, isPageMetaModule, islandsV2ServerOnlyPlugin, noCodeQuery, realPath, resolveExportFiles } from './server-only.ts'

type WebpackBuildContext = Extract<NativeBuildContext, { framework: 'webpack' }>
type WebpackCompiler = WebpackBuildContext['compiler']

const STYLE_QUERY_RE = /[?&]type=style/
const MACRO_QUERY_RE = /[?&]macro=true/
// An `import`, a `require()` and a `new URL()` each match other conditions of a package export.
const DEPENDENCY_TYPES = ['esm', 'commonjs', 'url']
const REGISTRIES = new WeakMap<Nuxt, IslandsV2Registry>()
const COMPILER_TRANSFORMS = new WeakMap<Nuxt, ReturnType<typeof createSsrLoadClientTransform>>()

export function hasActiveIslands (nuxt: Nuxt): boolean {
  const islands = nuxt.options.experimental.componentIslands
  if (!islands) {
    return false
  }
  if (nuxt.options.dev || islands !== 'auto') {
    return true
  }
  for (const app of Object.values(nuxt.apps)) {
    if (app.pages && hasServerPage(app.pages)) {
      return true
    }
    if (app.components?.some(c => c.mode === 'server' && !app.components!.some(other => other.pascalName === c.pascalName && other.mode === 'client'))) {
      return true
    }
  }
  return false
}

function hasServerPage (pages: NuxtPage[]): boolean {
  return pages.some(page => page.mode === 'server' || (page.children ? hasServerPage(page.children) : false))
}

export function withIslandsV2CompilerOptions (nuxt: Nuxt): void {
  if (!nuxt.options.experimental.componentIslands) {
    return
  }
  const transform = transformOf(nuxt)
  const compilerOptions = nuxt.options.vue.compilerOptions
  const existing = compilerOptions.nodeTransforms ?? []
  const nodeTransforms = existing.includes(transform)
    ? existing
    : [...existing, transform, ssrSlotFallbackTransform, ssrVNodeBranchTransform]
  nuxt.options.vue.compilerOptions = {
    ...compilerOptions,
    nodeTransforms,
    ssrRuntimeModuleName: SSR_RUNTIME_MODULE,
  }
}

export function setupIslandsV2NonVite (nuxt: Nuxt): void {
  const registry = registryOf(nuxt)
  const { componentIndex, serverOnlyFiles, collectFiles } = createScanState(nuxt)
  const warned = new Set<string>()
  const root = nuxt.options.srcDir

  const makeScanOptions = (scanned: IslandsV2Registry['components']) => ({
    root,
    ...componentIndex(),
    resolveImport: async (source: string, importer: string) => {
      try {
        const resolved = await resolvePath(source, { cwd: dirname(importer), alias: nuxt.options.alias })
        if (isAbsolute(resolved) && existsSync(resolved)) { return resolved }
      } catch {
        // Fallback handled by `resolveSource`.
      }
    },
    registerTarget (sfcFile: string, tag: string, target: { path: string, export: string, mount?: boolean }) {
      const ref = toChunkRef(target.path, root)
      const chunk = nuxt.options.dev ? ref : hashChunkRef(ref)
      if (registry.targets.get(target.path) !== chunk) {
        for (const [file, other] of registry.targets) {
          if (other === chunk && file !== target.path && canonicalPath(file) !== canonicalPath(target.path)) {
            throw bundlerDiagnostics.NUXT_B7047({ chunk, files: [file, target.path] }, { method: 'error' })
          }
        }
      }
      let tags = scanned.get(sfcFile)
      if (!tags) { scanned.set(sfcFile, tags = new Map()) }
      tags.set(tag, { chunk, exportName: target.export, mount: target.mount })
      if (registry.targets.get(target.path) === chunk) { return }
      registry.targets.set(target.path, chunk)
      registry.invalidate?.()
    },
    warn (key: string, report: () => Error) {
      if (warned.has(key)) { return }
      warned.add(key)
      report()
    },
  })

  const scanAll = async () => {
    if (!hasActiveIslands(nuxt)) { return }
    const files = await collectFiles()
    const scanned: IslandsV2Registry['components'] = new Map()
    await scanClientTargets(files, makeScanOptions(scanned))
    registry.components.clear()
    for (const [file, tags] of scanned) { registry.components.set(file, tags) }
    pruneTargets(registry)
  }

  let pendingManifestUpdate = false
  registry.invalidate = () => { pendingManifestUpdate = true }

  nuxt.options.alias['#islands-v2-manifest'] = resolve(nuxt.options.buildDir, 'islands-v2-manifest.mjs')

  addTemplate({
    filename: 'islands-v2-manifest.mjs',
    write: true,
    dependsOn: ['pages'],
    async getContents () {
      await scanAll()
      pendingManifestUpdate = false
      return genUniversalManifest(registry)
    },
  })

  if (nuxt.options.dev) {
    nuxt.hook('builder:watch', async (event, relativePath) => {
      if (!relativePath.endsWith('.vue')) { return }
      const file = normalize(resolve(nuxt.options.srcDir, relativePath))
      const code = event === 'unlink' ? undefined : await readFile(file, 'utf8').catch(() => undefined)
      if (code === undefined) {
        registry.components.delete(file)
      } else {
        const scanned: IslandsV2Registry['components'] = new Map()
        await scanSfcSource(code, file, makeScanOptions(scanned))
        registry.components.set(file, scanned.get(file) ?? new Map())
      }
      if (pruneTargets(registry)) { pendingManifestUpdate = true }
      if (pendingManifestUpdate) {
        pendingManifestUpdate = false
        await updateTemplates({ filter: t => t.filename === 'islands-v2-manifest.mjs' })
      }
    })
  }

  let serverCompiler: WebpackCompiler | undefined
  const captureCompiler = { apply (compiler: unknown) { serverCompiler = compiler as WebpackCompiler } }
  addBuildPlugin({ webpack: () => captureCompiler, rspack: () => captureCompiler }, { client: false })
  addBuildPlugin(createUnplugin(() => islandsV2NonViteServerOnlyPlugins(nuxt, serverOnlyFiles, () => serverCompiler)), { server: false })
}

/**
 * Refuse client loads of server-only files in builds without Vite.
 */
export function islandsV2NonViteServerOnlyPlugins (nuxt: Nuxt, serverOnlyFiles: () => ServerOnlyFiles, serverCompiler: () => WebpackCompiler | undefined): UnpluginOptions[] {
  const root = nuxt.options.srcDir
  let cachedCanonical: { source: ServerOnlyFiles, canonical: ReturnType<typeof canonicalize> } | undefined
  const realPaths = new Map<string, string>()
  const canonicalCache = createCanonicalPathCache()
  const getCanonical = (ctx: UnpluginBuildContext) => {
    const source = serverOnlyFiles()
    if (cachedCanonical?.source !== source) {
      realPaths.clear()
      canonicalCache.clear()
      // Only the bundler's resolver applies its aliases, export conditions and module directories.
      const { loaderContext } = ctx.getNativeBuildContext!() as WebpackBuildContext
      const clientResolvers = DEPENDENCY_TYPES.map((dependencyType) => {
        const resolveId = loaderContext!.getResolve({ dependencyType })
        return (id: string) => resolveId(nuxt.options.rootDir, id)
      })
      const { resolverFactory } = serverCompiler() ?? {}
      const serverResolvers = resolverFactory
        ? DEPENDENCY_TYPES.map((dependencyType) => {
            const resolver = resolverFactory.get('normal', { dependencyType })
            return (id: string) => new Promise(resolve => resolver.resolve({}, nuxt.options.rootDir, id, {}, (_, path) => resolve(path)))
          })
        : []
      cachedCanonical = { source, canonical: canonicalize(source, clientResolvers, serverResolvers, canonicalCache) }
    }
    return cachedCanonical.canonical
  }
  const getRealPath = (path: string) => {
    let real = realPaths.get(path)
    if (real === undefined) {
      real = realPath(path, canonicalCache)
      realPaths.set(path, real)
    }
    return real
  }
  const findServerOnly = async (ctx: UnpluginBuildContext, candidates: string[]) => {
    let pending: ReturnType<typeof canonicalize>
    let resolved: Awaited<ReturnType<typeof canonicalize>>
    do {
      pending = getCanonical(ctx)
      resolved = await pending
    } while (cachedCanonical?.canonical !== pending)
    if (!resolved.files.size) { return }
    for (const candidate of candidates) {
      if (!isAbsolute(candidate)) { continue }
      const real = getRealPath(candidate)
      if (resolved.files.has(real)) { return { file: real, page: resolved.pages.has(real) } }
    }
  }

  return [
    {
      name: 'nuxt:islands-v2-server-only',
      enforce: 'pre',
      watchChange () {
        cachedCanonical = undefined
        realPaths.clear()
        canonicalCache.clear()
      },
      async load (id) {
        if (id.startsWith('\0')) { return }
        if (DEVICE_PREFIX_RE.test(id) && serverOnlyFiles().files.size) {
          throw deviceRefusal(id)
        }
        const query = noCodeQuery(id)
        const [path, ...reads] = idPaths(id)
        const cut = await findServerOnly(this, reads)
        if (cut) {
          throw bundlerDiagnostics.NUXT_B7044({ file: relative(root, cut.file) }, { method: 'error' })
        }
        if (query === 'wrapper' || query === 'style') { return }
        const match = path ? await findServerOnly(this, [path]) : undefined
        if (match && !(query === 'macro' && match.page)) {
          throw bundlerDiagnostics.NUXT_B7044({ file: relative(root, match.file) }, { method: 'error' })
        }
      },
      transform: {
        filter: { id: STYLE_QUERY_RE },
        async handler (code, id) {
          if (noCodeQuery(id) === 'style' && await findServerOnly(this, idPaths(id))) {
            return { code, map: { version: 3, sources: [], names: [], mappings: ';' } }
          }
        },
      },
    },
    {
      name: 'nuxt:islands-v2-server-only-macro',
      enforce: 'post',
      transform: {
        filter: { id: MACRO_QUERY_RE },
        async handler (code, id) {
          const match = noCodeQuery(id) === 'macro' ? await findServerOnly(this, idPaths(id)) : undefined
          if (!match?.page) { return }
          if (!isPageMetaModule(parseModule(code, id).program as unknown as Parameters<typeof isPageMetaModule>[0])) {
            throw bundlerDiagnostics.NUXT_B7044({ file: relative(root, match.file) }, { method: 'error' })
          }
          return { code, map: { version: 3, sources: [], names: [], mappings: ';' } }
        },
      },
    },
  ]
}

function createScanState (nuxt: Nuxt) {
  let components: Component[] = Object.values(nuxt.apps).flatMap(app => app.components ?? [])
  let indexed: { components: Component[], index: ComponentIndex } | undefined
  nuxt.hook('components:extend', (extended) => { components = extended })
  const componentIndex = () => {
    if (indexed?.components !== components) { indexed = { components, index: indexComponents(components) } }
    return indexed.index
  }
  let serverOnly: { components: Component[], pages: Array<NuxtPage[] | undefined>, files: ServerOnlyFiles } | undefined
  // A module may change pages or components in place while Nuxt regenerates the app.
  nuxt.hook('app:templatesGenerated', () => { serverOnly = undefined })
  // Called on every client module load.
  const serverOnlyFiles = () => {
    if (serverOnly?.components !== components || pagesChanged(nuxt, serverOnly.pages)) {
      const pages = Object.values(nuxt.apps).map(app => app.pages)
      serverOnly = { components, pages, files: collectServerOnlyFiles(nuxt, components, pages) }
    }
    return serverOnly.files
  }

  const dirs = [...new Set(getLayerDirectories(nuxt).map(layer => resolve(layer.app)))]
  const collectFiles = async () => {
    const files = await runWithNuxtContext(nuxt, () => collectSfcFiles(dirs))
    for (const component of components) {
      if (component.filePath && !component._raw && component.filePath.endsWith('.vue') && isAbsolute(component.filePath) && existsSync(component.filePath)) {
        files.add(normalize(component.filePath))
      }
    }
    const visitPages = (pages: NuxtPage[]) => {
      for (const page of pages) {
        if (page.file?.endsWith('.vue') && isAbsolute(page.file) && existsSync(page.file)) {
          files.add(normalize(page.file))
        }
        if (page.children) { visitPages(page.children) }
      }
    }
    for (const app of Object.values(nuxt.apps)) {
      if (app.pages) { visitPages(app.pages) }
    }
    return files
  }
  return { componentIndex, serverOnlyFiles, collectFiles }
}

export function IslandsV2Plugins (nuxt: Nuxt): Plugin[] {
  const islands = nuxt.options.experimental.componentIslands
  if (!islands) {
    return []
  }

  const { componentIndex, serverOnlyFiles, collectFiles } = createScanState(nuxt)
  return [
    islandsV2ScanPlugin({
      registry: registryOf(nuxt),
      collectFiles,
      components: componentIndex,
      dev: nuxt.options.dev,
    }),
    islandsV2ManifestPlugin(registryOf(nuxt), {
      remote: typeof islands === 'object' && islands.remoteIsland
        ? {
            dev: nuxt.options.dev,
            buildAssetsDir: nuxt.options.app.buildAssetsDir,
            clientBuild: {
              wait: () => waitForClientBuild(nuxt),
              register: state => addClientBuildState('islands-v2-chunk-paths', state, nuxt),
            },
          }
        : undefined,
    }),
    ...islandsV2ServerOnlyPlugin({ registry: registryOf(nuxt), serverOnlyFiles }),
    // a build tree-shakes the re-exports of the runtime module
    ...nuxt.options.dev ? [IslandsSsrRuntimeImportPlugin().vite() as Plugin] : [],
  ]
}

export function withIslandsV2NodeTransform (nuxt: Nuxt, options: VuePluginOptions = {}): VuePluginOptions {
  if (!nuxt.options.experimental.componentIslands) {
    return options
  }
  const transform = transformOf(nuxt)
  const compilerOptions = options.template?.compilerOptions
  const existing = compilerOptions?.nodeTransforms ?? []
  const nodeTransforms = existing.includes(transform)
    ? existing
    : [...existing, transform, ssrSlotFallbackTransform, ssrVNodeBranchTransform]
  return {
    ...options,
    template: {
      ...options.template,
      compilerOptions: {
        ...compilerOptions,
        nodeTransforms,
        ssrRuntimeModuleName: SSR_RUNTIME_MODULE,
      },
    },
  }
}

/** The compiler transforms islands v2 adds, so a Vue plugin can drop them again. */
export function islandsV2NodeTransforms (nuxt: Nuxt) {
  return [transformOf(nuxt), ssrSlotFallbackTransform, ssrVNodeBranchTransform]
}

function transformOf (nuxt: Nuxt) {
  let transform = COMPILER_TRANSFORMS.get(nuxt)
  if (!transform) {
    const registry = registryOf(nuxt)
    transform = createSsrLoadClientTransform((file, tag) => registry.components.get(file)?.get(tag))
    COMPILER_TRANSFORMS.set(nuxt, transform)
  }
  return transform
}

function pagesChanged (nuxt: Nuxt, pages: Array<NuxtPage[] | undefined>): boolean {
  let index = 0
  for (const name in nuxt.apps) {
    if (nuxt.apps[name]!.pages !== pages[index++]) { return true }
  }
  return index !== pages.length
}

function collectServerOnlyFiles (nuxt: Nuxt, components: Component[], pages: Array<NuxtPage[] | undefined>): ServerOnlyFiles {
  // The pages module registers the page meta plugin only when it is on.
  const pagesEnabled = nuxt.options.pages?.enabled === true
  const files = new Set<string>()
  const serverPages = new Set<string>()
  // A file also registered in a client or universal mode is legitimately imported on the client.
  const clientFiles = new Set<string>()
  for (const component of components) {
    if (!component.filePath || component._raw) { continue }
    const set = component.mode === 'server' ? files : clientFiles
    set.add(component.filePath)
  }
  const visit = (pages: NuxtPage[]) => {
    for (const page of pages) {
      const set = page.mode === 'server' ? files : clientFiles
      if (page.file) { set.add(page.file) }
      if (page.file && page.mode === 'server' && pagesEnabled) { serverPages.add(page.file) }
      if (page.children) { visit(page.children) }
    }
  }
  for (const appPages of pages) {
    if (appPages) { visit(appPages) }
  }
  for (const file of clientFiles) {
    files.delete(file)
    serverPages.delete(file)
  }
  for (const file of [...files]) {
    if (isAbsolute(file)) { continue }
    const dirs = [nuxt.options.rootDir, ...nuxt.options.modulesDir]
    for (const target of resolveExportFiles(resolveAlias(file, nuxt.options.alias), dirs)) { files.add(target) }
  }
  return { files, pages: serverPages, clientFiles }
}

function registryOf (nuxt: Nuxt): IslandsV2Registry {
  let registry = REGISTRIES.get(nuxt)
  if (!registry) {
    REGISTRIES.set(nuxt, registry = { targets: new Map(), components: new Map() })
  }
  return registry
}
