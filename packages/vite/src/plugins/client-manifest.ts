import { readFileSync } from 'node:fs'
import { rm } from 'node:fs/promises'

import { relative, resolve } from 'pathe'
import { withTrailingSlash, withoutLeadingSlash } from 'ufo'
import escapeRE from 'escape-string-regexp'
import { normalizeViteManifest, precomputeDependencies } from 'vue-bundle-renderer'
import { serialize } from 'seroval'
import type { Manifest as RendererManifest } from 'vue-bundle-renderer'
import type { Plugin, Manifest as ViteClientManifest } from 'vite'
import { setBuildOutput } from '@nuxt/kit'
import { addClientBuildState, bundlerDiagnostics, setServerBuild, useServerBuild, waitForClientBuild } from '@nuxt/kit/internal'
import type { Nuxt } from '@nuxt/schema'
import { resolveClientEntry, resolveClientManifestFile } from '../utils/config.ts'

export function ClientManifestPlugin (nuxt: Nuxt): Plugin {
  let clientEntry: string
  let key: string
  let disableCssCodeSplit: boolean
  let manifestFile: string
  let manifestFileName: string

  let precomputedCode = 'export default undefined'
  // Default empty manifest so the build output is loadable before the real one is populated.
  let manifestCode = 'export default {}'

  /**
   * Whether the server build bundles the app rather than being a pass of its own, in which
   * case it reads these outputs *while* it bundles, before `closeBundle` has run for it.
   * Finalisation is therefore pulled by whoever reads them rather than pushed by the hook.
   */
  const serverBundlesApp = !useServerBuild(nuxt).buildsSeparately

  let clientBundleGenerated = false

  // captured in-memory from the client bundle where the server build bundles the app, as a
  // deploy target may build the server before the client manifest is written to disk
  let rawClientManifest: ViteClientManifest | undefined
  // `finalizeBuildManifest` edits `rawClientManifest` in place, so the build cache keeps
  // the manifest as the client build emitted it
  let rawClientManifestSource: string | undefined

  if (serverBundlesApp && !nuxt.options.dev) {
    addClientBuildState<string | undefined>('client-manifest', {
      save: () => rawClientManifestSource,
      restore: (source) => {
        if (!source) { return }
        rawClientManifest = JSON.parse(source) as ViteClientManifest
        clientBundleGenerated = true
      },
    }, nuxt)
  }

  let finalized: Promise<void> | undefined
  const finalize = () => (finalized ??= finalizeBuildManifest())

  setBuildOutput('clientPrecomputed', async () => {
    if (serverBundlesApp && !nuxt.options.dev) { await finalize() }
    return precomputedCode
  })
  setBuildOutput('clientManifest', async () => {
    // in dev there is no client bundle to read, and the server build bundles the renderer
    // itself, so the manifest it renders against is the dev one
    if (serverBundlesApp && nuxt.options.dev) {
      return 'export default ' + serialize(normalizeViteManifest(buildDevClientManifest()))
    }
    if (serverBundlesApp) { await finalize() }
    return manifestCode
  })

  // This is only used for ssr: false - when ssr is enabled we use vite-node runtime manifest
  const buildDevClientManifest = (): RendererManifest => ({
    '@vite/client': {
      isEntry: true,
      file: '@vite/client',
      css: [],
      module: true,
      resourceType: 'script',
    },
    ...nuxt.options.features.noScripts === 'all'
      ? {}
      : {
          [clientEntry]: {
            isEntry: true,
            file: clientEntry,
            module: true,
            resourceType: 'script',
          },
        },
  })

  return {
    name: 'nuxt:client-manifest',
    // needs to run after server build (or after client build if there is no server build)
    applyToEnvironment: environment => environment.name === 'ssr' || environment.name === 'client',
    generateBundle: {
      order: 'post',
      handler (_options, bundle) {
        if (nuxt.options.dev || this.environment?.name !== 'client') { return }
        clientBundleGenerated = true
        if (!serverBundlesApp) { return }
        const asset = bundle[manifestFileName]
        if (asset?.type === 'asset') {
          rawClientManifestSource = asset.source.toString()
          rawClientManifest = JSON.parse(rawClientManifestSource) as ViteClientManifest
        }
      },
    },
    configResolved (config) {
      clientEntry = resolveClientEntry(config)
      key = relative(config.root, clientEntry)
      disableCssCodeSplit = config.build?.cssCodeSplit === false
      if (!nuxt.options.dev) {
        const clientBuild = config.environments.client?.build ?? config.build
        manifestFileName = resolveClientManifestFile(clientBuild.manifest)
        manifestFile = resolve(clientBuild.outDir, manifestFileName)
        setServerBuild({
          input: {
            clientDir: () => clientBuild.outDir,
            clientManifest: () => manifestFile,
          },
        }, nuxt)
      }
    },
    async closeBundle () {
      if (this.environment?.name !== 'ssr') { return }
      // Where the server build reads these outputs while it bundles, finalisation has
      // already been pulled by it (see `finalize`), and the manifest is gone from the
      // client output by now.
      if (serverBundlesApp && !nuxt.options.dev) { return }
      await finalize()
    },
  }

  async function finalizeBuildManifest (): Promise<void> {
    await waitForClientBuild(nuxt)
    if (!nuxt.options.dev && !clientBundleGenerated) {
      // The client build never produced a bundle (for example, a build aborted
      // before it ran), so there is no manifest to finalise.
      return
    }

    const clientManifest = nuxt.options.dev
      ? buildDevClientManifest()
      : rawClientManifest ?? JSON.parse(readManifestFromDisk()) as ViteClientManifest
    const manifestEntries = Object.values(clientManifest)

    const buildAssetsDir = withTrailingSlash(withoutLeadingSlash(nuxt.options.app.buildAssetsDir))
    const BASE_RE = new RegExp(`^${escapeRE(buildAssetsDir)}`)

    for (const entry of manifestEntries) {
      entry.file &&= entry.file.replace(BASE_RE, '')
      for (const item of ['css', 'assets'] as const) {
        entry[item] &&= entry[item].map((i: string) => i.replace(BASE_RE, ''))
      }
    }

    if (disableCssCodeSplit) {
      for (const entry of manifestEntries) {
        if (entry.file?.endsWith('.css')) {
          clientManifest[key]!.css ||= []
          ;(clientManifest[key]!.css as string[]).push(entry.file)
          break
        }
      }
    }

    const manifest = normalizeViteManifest(clientManifest)
    await nuxt.callHook('build:manifest', manifest)

    precomputedCode = 'export default ' + serialize(precomputeDependencies(manifest))
    manifestCode = 'export default ' + serialize(manifest)

    if (!nuxt.options.dev) {
      await rm(manifestFile, { force: true })
    }
  }

  function readManifestFromDisk (): string {
    try {
      return readFileSync(manifestFile, 'utf-8')
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') {
        throw bundlerDiagnostics.NUXT_B7021({ manifestFile }, { method: 'error' })
      }
      throw error
    }
  }
}
