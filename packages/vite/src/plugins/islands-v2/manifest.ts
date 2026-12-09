import { genDynamicImport, genImport, genObjectFromRawEntries, genString } from 'knitwork'
import { joinURL } from 'ufo'
import type { Plugin, Rollup } from 'vite'

/**
 * Client chunk a `v-load-client` tag loads. The template transform writes it into the SSR render call
 * as literals.
 */
export interface IslandsV2ClientTarget {
  /**
   * Chunk ref (see `toChunkRef`), the key the server marker and the client import table share.
   */
  chunk: string
  exportName: string
  /**
   * Mounts the component on the client instead of hydrating, as its `.server.vue` half rendered the HTML.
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
   * Serves the targets to hosts that load this app's islands remotely. The client build emits each
   * as its own chunk, and the server manifest exports their paths relative to the app base URL.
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
const IMPORT_FN_ID = '#app/components/islands-v2/import-fn'

/**
 * Provides `#islands-v2-manifest`. On the client it exports `importFn`, which the island loader uses
 * to load `v-load-client` chunks. On the server `importFn` throws, and `chunkPaths` gives the client
 * path of each chunk for remote hosts.
 */
export function islandsV2ManifestPlugin (registry: IslandsV2Registry, options: IslandsV2ManifestOptions = {}): Plugin {
  const { remote } = options
  // Chunk ref to Rollup reference id, then to the output path once the client bundle is generated.
  const emitted = new Map<string, string>()
  const builtPaths = new Map<string, string>()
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
      registry.invalidate = () => {
        for (const environment of Object.values(server.environments)) {
          const mod = environment.moduleGraph.getModuleById(MANIFEST_RESOLVED_ID)
          if (mod) { environment.moduleGraph.invalidateModule(mod) }
        }
      }
    },
    buildStart: {
      // After the scan plugin's `buildStart`, which fills the registry.
      order: 'post',
      sequential: true,
      handler () {
        if (!remote || remote.dev || this.environment.config.consumer !== 'client') { return }
        for (const [filePath, chunk] of registry.targets) {
          // `strict` keeps the module's exports as written, so a remote host can import them by name.
          emitted.set(chunk, this.emitFile({ type: 'chunk', id: filePath, preserveSignature: 'strict' }))
        }
      },
    },
    generateBundle (_, bundle) {
      if (this.environment.config.consumer !== 'client' || !emitted.size) { return }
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
        return remote && !remote.dev ? builtServerManifest(this) : serverManifest(remoteChunkPaths())
      }
      // Build `importFn` on first call: the app entry imports this module,
      // so `createImportFn` may not be initialized yet when it loads.
      return [
        genImport(IMPORT_FN_ID, [{ name: 'createImportFn', as: '__createImportFn' }]),
        `const __table = ${genObjectFromRawEntries([...registry.targets].map(([filePath, chunk]) => [chunk, genDynamicImport(filePath)]))}`,
        'let __importFn',
        'export const importFn = (src, exportName) => (__importFn ??= __createImportFn(__table))(src, exportName)',
      ].join('\n')
    },
  }

  async function builtServerManifest (ctx: Rollup.PluginContext): Promise<string> {
    await remote?.clientBuild?.wait()
    const missing = [...registry.targets.values()].filter(chunk => !builtPaths.has(chunk))
    if (missing.length) {
      ctx.error(`[nuxt] [islands] the client build gave no built path for the remote island chunks ${missing.map(chunk => `\`${chunk}\``).join(', ')}, so the server manifest cannot tell remote hosts where to load them.`)
    }
    return serverManifest(builtPaths)
  }

  /**
   * Client path of each target for remote hosts in dev, the module the dev server serves.
   */
  function remoteChunkPaths (): Map<string, string> {
    if (!remote) { return new Map() }
    const paths = new Map<string, string>()
    for (const [filePath, chunk] of registry.targets) {
      paths.set(chunk, chunk.startsWith('/') ? joinURL(remote.buildAssetsDir, chunk) : joinURL(remote.buildAssetsDir, '@fs', filePath))
    }
    return paths
  }
}

function serverManifest (chunkPaths: Map<string, string>): string {
  return [
    `export function importFn (src) { throw new Error(${genString('[nuxt] [islands] `v-load-client` chunks only load on the client, cannot load ')} + JSON.stringify(src)) }`,
    `export const chunkPaths = ${genObjectFromRawEntries([...chunkPaths].map(([chunk, path]) => [chunk, genString(path)]))}`,
  ].join('\n')
}
