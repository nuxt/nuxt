import { genDynamicImport, genImport, genObjectFromRawEntries, genString } from 'knitwork'
import { joinURL } from 'ufo'
import type { Plugin, ViteDevServer } from 'vite'
import { bundlerDiagnostics } from '@nuxt/kit/internal'

/**
 * Client chunk a `v-load-client` tag loads.
 * The template transform writes it into the SSR render call as literals.
 */
export interface IslandsV2ClientTarget {
  /**
   * Chunk ref, the key the server marker and the client import table share.
   * It is the source path from `toChunkRef` in dev, and its `hashChunkRef` hash in production.
   */
  chunk: string
  exportName: string
  /**
   * Mounts the component instead of hydrating it, as its `.server.vue` half rendered the HTML.
   */
  mount?: boolean
}

/**
 * Scanned `v-load-client` targets, the component files those tags load.
 * Shared by the scan, the template transform and the manifest plugin.
 */
export interface IslandsV2Registry {
  /**
   * Chunk ref of every registered target, by absolute file path.
   */
  targets: Map<string, string>
  /**
   * Targets of each scanned SFC, by absolute file path then by template tag as written.
   */
  components: Map<string, Map<string, IslandsV2ClientTarget>>
  /**
   * Invalidates the dev manifest module when a new target is registered.
   */
  invalidate?: () => void
}

export interface IslandsV2ManifestOptions {
  /**
   * Serves the targets to hosts that load this app's islands remotely.
   * The client build emits each as its own chunk, and the server manifest exports their paths.
   * Those paths are relative to the app base URL.
   */
  remote?: {
    dev: boolean
    /**
     * `app.buildAssetsDir`, under which the dev server serves client modules.
     */
    buildAssetsDir: string
    /**
     * Links the server manifest to the client build, which fills the built chunk paths.
     */
    clientBuild?: {
      /**
       * Resolves once the client build has finished, as it can run alongside the server build.
       */
      wait: () => Promise<void>
      /**
       * Registers the built chunk paths as client build state, which a build cache hit restores.
       */
      register: (state: { save: () => Record<string, string>, restore: (paths: Record<string, string>) => void }) => void
    }
  }
}

const MANIFEST_ID = '#islands-v2-manifest'
const MANIFEST_RESOLVED_ID = '\0nuxt:islands-v2-manifest'
const IMPORT_FN_ID = '#islands-v2/utils/import-fn'

/**
 * Provide `#islands-v2-manifest`. On the client, its `importFn` loads `v-load-client` chunks.
 * On the server, `importFn` throws and `chunkPaths` gives each chunk's client path for remote hosts.
 */
export function islandsV2ManifestPlugin (registry: IslandsV2Registry, options: IslandsV2ManifestOptions = {}): Plugin {
  const { remote } = options
  // Chunk ref to Rollup reference id, then to the output path once the client bundle is generated.
  const emitted = new Map<string, string>()
  const builtPaths = new Map<string, string>()
  const servers = new Set<ViteDevServer>()
  if (remote && !remote.dev) {
    remote.clientBuild?.register({
      save: () => Object.fromEntries(builtPaths),
      restore: (paths) => {
        builtPaths.clear()
        for (const [chunk, path] of Object.entries(paths)) { builtPaths.set(chunk, path) }
      },
    })
  }

  return {
    name: 'nuxt:islands-v2-manifest',
    resolveId: {
      order: 'pre',
      handler (id) {
        if (id === MANIFEST_ID) { return MANIFEST_RESOLVED_ID }
      },
    },
    configureServer (server) {
      // Without the Vite Environment API, the client and the server builds each have a dev server.
      servers.add(server)
      registry.invalidate = () => {
        const timestamp = Date.now()
        for (const environment of [...servers].flatMap(devServer => Object.values(devServer.environments))) {
          const mod = environment.moduleGraph.getModuleById(MANIFEST_RESOLVED_ID)
          if (!mod) { continue }
          environment.moduleGraph.invalidateModule(mod)
          if (environment.config.consumer === 'client') {
            environment.hot.send({
              type: 'update',
              updates: [{
                type: 'js-update',
                path: mod.url,
                acceptedPath: mod.url,
                timestamp,
              }],
            })
          }
        }
      }
    },
    buildStart: {
      // After the scan plugin's `buildStart`, which fills the registry.
      order: 'post',
      handler () {
        if (!remote || remote.dev || this.environment.config.consumer !== 'client') { return }
        emitted.clear()
        for (const [filePath, chunk] of registry.targets) {
          // `strict` keeps the module's exports as written, so a remote host can import them by name.
          emitted.set(chunk, this.emitFile({ type: 'chunk', id: filePath, preserveSignature: 'strict' }))
        }
      },
    },
    generateBundle (_, bundle) {
      if (this.environment.config.consumer !== 'client' || !emitted.size) { return }
      builtPaths.clear()
      const fileNames = new Set<string>()
      for (const [chunk, referenceId] of emitted) {
        const fileName = this.getFileName(referenceId)
        fileNames.add(fileName)
        builtPaths.set(chunk, `/${fileName}`)
      }
      // Emitted chunks are entries, which the page renderer would otherwise load on every page.
      for (const output of Object.values(bundle)) {
        if (output.type === 'chunk' && fileNames.has(output.fileName)) { output.isEntry = false }
      }
    },
    load (id) {
      if (id !== MANIFEST_RESOLVED_ID) { return }
      if (this.environment.config.consumer !== 'client') {
        return remote && !remote.dev ? builtServerManifest() : serverManifest(remoteChunkPaths())
      }
      return genClientManifest(registry, this.environment.mode === 'dev')
    },
  }

  async function builtServerManifest (): Promise<string> {
    await remote?.clientBuild?.wait()
    const missing = [...registry.targets.values()].filter(chunk => !builtPaths.has(chunk))
    if (missing.length) {
      throw bundlerDiagnostics.NUXT_B7046({ chunks: missing }, { method: 'error' })
    }
    return serverManifest(builtPaths)
  }

  function remoteChunkPaths (): Map<string, string> {
    if (!remote) { return new Map() }
    const paths = new Map<string, string>()
    for (const [filePath, chunk] of registry.targets) {
      paths.set(chunk, chunk.startsWith('/') ? joinURL(remote.buildAssetsDir, chunk) : joinURL(remote.buildAssetsDir, '@fs', filePath))
    }
    return paths
  }
}

/**
 * Remove the targets whose chunk no scanned SFC uses any more, and tell whether any were removed.
 */
export function pruneTargets (registry: IslandsV2Registry): boolean {
  const used = new Set<string>()
  for (const tags of registry.components.values()) {
    for (const { chunk } of tags.values()) { used.add(chunk) }
  }
  let pruned = false
  for (const [file, chunk] of registry.targets) {
    if (!used.has(chunk)) {
      registry.targets.delete(file)
      pruned = true
    }
  }
  return pruned
}

export function genClientManifest (registry: IslandsV2Registry, dev: boolean): string {
  // Build `importFn` on first call. The app entry imports this module.
  // `createImportFn` may not be initialized yet when it loads.
  const table = genObjectFromRawEntries([...registry.targets].map(([filePath, chunk]) => [chunk, genDynamicImport(filePath)]))
  const lines = [genImport(IMPORT_FN_ID, [{ name: 'createImportFn', as: '__createImportFn' }])]
  if (dev) {
    // Every evaluation of this module updates one table, which the `importFn` of the first evaluation also reads.
    lines.push(
      `const __entries = ${table}`,
      'const __table = import.meta.hot ? (import.meta.hot.data.islandsV2Table ??= {}) : __entries',
      'if (__table !== __entries) {',
      '  for (const key of Object.keys(__table)) { delete __table[key] }',
      '  Object.assign(__table, __entries)',
      '}',
    )
  } else {
    lines.push(`const __table = ${table}`)
  }
  lines.push(
    'let __importFn',
    'export const importFn = (src, exportName) => (__importFn ??= __createImportFn(__table))(src, exportName)',
  )
  if (dev) {
    lines.push('if (import.meta.hot) { import.meta.hot.accept() }')
  }
  return lines.join('\n')
}

export function genUniversalManifest (registry: IslandsV2Registry): string {
  return [
    genImport(IMPORT_FN_ID, [{ name: 'createImportFn', as: '__createImportFn' }]),
    `const __table = import.meta.client ? ${genObjectFromRawEntries([...registry.targets].map(([filePath, chunk]) => [chunk, genDynamicImport(filePath)]))} : {}`,
    'let __importFn',
    `export const importFn = import.meta.client ? (src, exportName) => (__importFn ??= __createImportFn(__table))(src, exportName) : (src) => { throw new Error(${genString('[nuxt] [islands] `v-load-client` chunks only load on the client, cannot load ')} + JSON.stringify(src)) }`,
    'export const chunkPaths = {}',
  ].join('\n')
}

export function serverManifest (chunkPaths: Map<string, string>): string {
  return [
    `export function importFn (src) { throw new Error(${genString('[nuxt] [islands] `v-load-client` chunks only load on the client, cannot load ')} + JSON.stringify(src)) }`,
    `export const chunkPaths = ${genObjectFromRawEntries([...chunkPaths].map(([chunk, path]) => [chunk, genString(path)]))}`,
  ].join('\n')
}
