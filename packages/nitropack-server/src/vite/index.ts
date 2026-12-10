import process from 'node:process'
import { randomBytes } from 'node:crypto'
import { rm } from 'node:fs/promises'
import type net from 'node:net'
import { join, resolve } from 'pathe'
import { joinURL, withoutTrailingSlash } from 'ufo'
import { resolveModulePath } from 'exsolve'
import { addVitePlugin, directoryToURL, resolvePath, setBuildOutput, tryUseNuxt } from '@nuxt/kit'
import { bundlerDiagnostics } from '@nuxt/kit/internal'
import type { EventHandler } from 'h3'
import type { Nitro } from 'nitropack/types'
import type { Nuxt } from '@nuxt/schema'
import type { ResolvedConfig } from 'vite'

import { distDir } from '../utils.ts'
import { applyDevServerCors, createViteDevHandler } from './dev-handler.ts'
import { trackInvalidates } from './invalidation.ts'
import { createViteDevSocketServer, pickSocketPath } from './socket-server.ts'
import type { ViteDevOptions } from './socket-server.ts'
import { SourcemapPreserverPlugin } from './sourcemap-preserver.ts'

export const VITE_DEV_OPTIONS_ID = '#internal/nuxt/vite-dev-options'

type SetDevHandler = (handler: EventHandler, options: { cors: (path: string) => boolean }) => void

/**
 * Renders in the Nitro dev worker through a module runner, which fetches each module from the
 * `ssr` environment of the Vite dev server over a socket.
 */
export function setupViteDev (nuxt: Nuxt, nitro: Nitro, setDevHandler: SetDevHandler): void {
  const { socketPath, parentDir } = pickSocketPath(process.platform)
  const options: ViteDevOptions = { socketPath, entryPath: '' }
  const devAssets404Token = randomBytes(16).toString('hex')
  let socketServer: net.Server | undefined

  let cleanedUp = false
  async function cleanupSocket () {
    if (cleanedUp) { return }
    cleanedUp = true
    if (socketServer?.listening) {
      await new Promise<void>(resolveClose => socketServer!.close(() => resolveClose()))
    }
    if (parentDir) {
      try {
        await rm(parentDir, { recursive: true, force: true })
      } catch {
        // mkdtemp directory cleanup is best-effort
      }
    }
  }
  nuxt.hook('close', cleanupSocket)

  nitro.options.virtual[VITE_DEV_OPTIONS_ID] = () => `export default ${JSON.stringify(options)}`
  nitro.options.alias['vite/module-runner'] = resolveModuleRunner(nuxt)
  nitro.options.plugins.push(
    resolve(distDir, 'runtime/vite/ssr-sourcemap'),
    resolve(distDir, 'runtime/vite/dev-client-css'),
    resolve(distDir, 'runtime/vite/warmup'),
  )

  const devAssets404 = resolve(distDir, 'runtime/handlers/dev-assets-404')
  if (nuxt.options.app.buildAssetsDir !== '/') {
    nitro.options.handlers.push(
      { route: withoutTrailingSlash(nuxt.options.app.buildAssetsDir), handler: devAssets404 },
      { route: joinURL(nuxt.options.app.buildAssetsDir, '**'), handler: devAssets404 },
    )
  }

  const serverEntryCode = `export { default } from ${JSON.stringify(resolve(distDir, 'runtime/vite/entry'))}`
  addVitePlugin(() => {
    // the app builder sets its own `serverEntry` before it resolves its plugins
    setBuildOutput('serverEntry', () => serverEntryCode, nuxt)
    return {
      name: 'nuxt:nitropack-vite-dev',
      apply: 'serve',
      async configureServer (server) {
        // early return if plugins are 'borrowed' for testing/storybook
        if (!tryUseNuxt()) {
          return
        }

        options.entryPath = resolveServerEntry(server.config)
        // the dev SSR entry only imports the app entry as it renders, so the runner is given
        // the app entry directly and evaluates the shared graph before the first request
        options.warmupPath = nuxt.options.ssr && nuxt.options.vite.warmupEntry !== false
          ? await resolvePath(join(nuxt.options.appDir, 'entry'))
          : undefined

        const invalidates = trackInvalidates(server)
        socketServer = createViteDevSocketServer(nuxt, server, socketPath, invalidates.collect)

        // `server.cors` is applied by Vite itself when the project configures it
        if (nuxt.options.vite.server?.cors === undefined) {
          options.devAssets404Token = devAssets404Token
          applyDevServerCors(nuxt, nitro, server, handler => handler === devAssets404)
        }
      },
      async buildEnd () {
        await cleanupSocket()
      },
    }
  })

  nuxt.hook('vite:serverCreated', (viteServer, { isServer }) => {
    if (!isServer) { return }
    setDevHandler(createViteDevHandler(viteServer, devAssets404Token), { cors: () => false })
  })
}

/** Keeps the source maps of the Vite server build for the Nitro build that bundles it. */
export function setupViteBuild (nuxt: Nuxt): void {
  addVitePlugin(() => SourcemapPreserverPlugin(nuxt))
}

function resolveServerEntry (config: ResolvedConfig): string {
  const input = config.environments.ssr?.build.rolldownOptions.input
  if (typeof input === 'string') {
    return input
  }
  if (input && !Array.isArray(input) && input.server) {
    return input.server
  }
  throw bundlerDiagnostics.NUXT_B7006({ input: JSON.stringify(input) }, { method: 'error' })
}

/** `vite/module-runner` of the Vite the app builder runs, for the Nitro dev worker to import. */
function resolveModuleRunner (nuxt: Nuxt): string {
  const rootURL = directoryToURL(nuxt.options.rootDir)
  const nuxtEntry = resolveModulePath('nuxt', { from: [import.meta.url, rootURL], try: true })
  const viteBuilder = nuxtEntry && resolveModulePath('@nuxt/vite-builder', { from: nuxtEntry, try: true })
  return resolveModulePath('vite/module-runner', { from: viteBuilder ? [viteBuilder, rootURL] : [rootURL, import.meta.url] })
}
