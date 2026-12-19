import type { Plugin, ResolvedConfig, Rollup } from 'vite'
import { normalize } from 'pathe'
import { bundlerDiagnostics } from '@nuxt/kit/internal'
import { type ComponentIndex, type ScanSfcOptions, canonicalPath, scanClientTargets, scanSfcSource } from './scan.ts'
import type { IslandsV2Registry } from './manifest.ts'
import { hashChunkRef, toChunkRef } from './compiler/paths.ts'

export interface IslandsV2ScanPluginOptions {
  registry: IslandsV2Registry
  /**
   * SFCs to scan at build start, across every Nuxt layer.
   */
  collectFiles: () => Promise<Iterable<string>>
  /**
   * Nuxt components, which SFCs use without a static import.
   * Their server-only files are refused as targets.
   */
  components: () => ComponentIndex
  /**
   * Keeps chunk refs as readable source paths, which production builds hash.
   */
  dev: boolean
}

/**
 * Scan SFC templates for `v-load-client` targets at `buildStart`.
 * The client manifest and the template transform then know them before any environment builds.
 * In dev, each transformed SFC is scanned again to pick up new targets.
 */
export function islandsV2ScanPlugin (options: IslandsV2ScanPluginOptions): Plugin {
  const { components, collectFiles, registry, dev } = options
  let config: ResolvedConfig
  let scanPromise: Promise<void> | undefined
  // Dev scans a file again on each transform, so each warning is shown only once.
  const warned = new Set<string>()

  const scanOptions = (ctx: Rollup.PluginContext, scanned: IslandsV2Registry['components']): ScanSfcOptions => ({
    root: config.root,
    ...components(),
    resolveImport: async (source, importer) => (await ctx.resolve(source, importer, { skipSelf: true }))?.id,
    registerTarget (sfcFile, tag, target) {
      const ref = toChunkRef(target.path, config.root)
      const chunk = dev ? ref : hashChunkRef(ref)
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
    warn (key, report) {
      if (warned.has(key)) { return }
      warned.add(key)
      report()
    },
  })

  return {
    name: 'nuxt:islands-v2-scan',
    enforce: 'pre',
    configResolved (resolvedConfig) {
      config = resolvedConfig
    },
    async buildStart () {
      scanPromise ??= collectFiles().then(async (files) => {
        const scanned: IslandsV2Registry['components'] = new Map()
        await scanClientTargets(files, scanOptions(this, scanned))
        for (const [file, tags] of scanned) { registry.components.set(file, tags) }
      })
      await scanPromise
    },
    async transform (code, id) {
      if (config.command !== 'serve' || id.includes('?') || !id.endsWith('.vue')) { return }
      const file = normalize(id)
      const scanned: IslandsV2Registry['components'] = new Map()
      await scanSfcSource(code, id, scanOptions(this, scanned))
      registry.components.set(file, scanned.get(file) ?? new Map())
    },
  }
}
