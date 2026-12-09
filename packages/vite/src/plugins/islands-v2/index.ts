import { resolve } from 'pathe'
import type { Plugin } from 'vite'
import type { Options as VuePluginOptions } from '@vitejs/plugin-vue'
import type { Component, Nuxt, NuxtPage } from '@nuxt/schema'
import { getLayerDirectories, runWithNuxtContext } from '@nuxt/kit'
import { addClientBuildState, isIslandsV2, waitForClientBuild } from '@nuxt/kit/internal'
import { createSsrLoadClientTransform } from './compiler/ssr-load-client.ts'
import { ssrSlotFallbackTransform } from './compiler/ssr-slot-fallback.ts'
import { type IslandsV2Registry, islandsV2ManifestPlugin } from './manifest.ts'
import { type ComponentIndex, collectSfcFiles, indexComponents } from './scan.ts'
import { islandsV2ScanPlugin } from './scan-plugin.ts'
import { type ServerOnlyFiles, islandsV2ServerOnlyPlugin } from './server-only.ts'

const SSR_RUNTIME_MODULE = '#app/components/islands-v2/ssr-runtime'
const REGISTRIES = new WeakMap<Nuxt, IslandsV2Registry>()

export function IslandsV2Plugins (nuxt: Nuxt): Plugin[] {
  const islands = nuxt.options.experimental.componentIslands
  if (!isIslandsV2(islands)) {
    return []
  }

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
      // The pages module registers the page meta plugin only when it is on.
      serverOnly = { components, pages, files: collectServerOnlyFiles(components, pages, nuxt.options.pages?.enabled === true) }
    }
    return serverOnly.files
  }

  const dirs = [...new Set(getLayerDirectories(nuxt).map(layer => resolve(layer.app)))]
  return [
    islandsV2ScanPlugin({
      registry: registryOf(nuxt),
      // `resolveFiles` reads the Nuxt ignore patterns from the Nuxt context.
      collectFiles: () => runWithNuxtContext(nuxt, () => collectSfcFiles(dirs)),
      components: componentIndex,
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
  ]
}

export function withIslandsV2NodeTransform (nuxt: Nuxt, options: VuePluginOptions = {}): VuePluginOptions {
  if (!isIslandsV2(nuxt.options.experimental.componentIslands)) {
    return options
  }
  const registry = registryOf(nuxt)
  const transform = createSsrLoadClientTransform((file, tag) => registry.components.get(file)?.get(tag))
  const compilerOptions = options.template?.compilerOptions
  return {
    ...options,
    template: {
      ...options.template,
      compilerOptions: {
        ...compilerOptions,
        nodeTransforms: [...compilerOptions?.nodeTransforms ?? [], transform, ssrSlotFallbackTransform],
        // Compiled SSR code imports its helpers from this module, which replaces Vue's
        // `ssrRenderTeleport` and `ssrRenderSlot` with ones that write markers.
        ssrRuntimeModuleName: SSR_RUNTIME_MODULE,
      },
    },
  }
}

function pagesChanged (nuxt: Nuxt, pages: Array<NuxtPage[] | undefined>): boolean {
  let index = 0
  for (const name in nuxt.apps) {
    if (nuxt.apps[name]!.pages !== pages[index++]) { return true }
  }
  return index !== pages.length
}

function collectServerOnlyFiles (components: Component[], pages: Array<NuxtPage[] | undefined>, pagesEnabled: boolean): ServerOnlyFiles {
  const files = new Set<string>()
  const serverPages = new Set<string>()
  // A file also registered in a client or universal mode is legitimately imported on the client.
  const clientFiles = new Set<string>()
  for (const component of components) {
    if (!component.filePath || component._raw) { continue }
    // Nuxt imports a component with `island: true` but no server mode on the client like any other.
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
  return { files, pages: serverPages }
}

/**
 * Registry shared by the plugins and the plugin-vue options of one Nuxt instance.
 */
function registryOf (nuxt: Nuxt): IslandsV2Registry {
  let registry = REGISTRIES.get(nuxt)
  if (!registry) {
    REGISTRIES.set(nuxt, registry = { targets: new Map(), components: new Map() })
  }
  return registry
}
