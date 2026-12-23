import { existsSync } from 'node:fs'
import type { EventType } from '@parcel/watcher'
import type { FSWatcher } from 'chokidar'
import { createIsIgnored, directoryToURL, ensureDependencyInstalled, getAddDependencyCommand, getLayerDirectories, importModule, isIgnored, recoverThrottledChanges, writeTypes } from '@nuxt/kit'
import { DEFAULT_JS_FILE_EXTENSIONS, buildDiagnostics, createIsScanIgnored, getScanIgnorePatterns, isBuildCacheEnabled, isWithinDir, useServerBuild } from '@nuxt/kit/internal'
import { consola } from 'consola'
import { debounce } from 'perfect-debounce'
import { dirname, join, normalize, relative, resolve } from 'pathe'
import { resolveModulePath } from 'exsolve'

import { isDirectory } from '../utils.ts'
import { generateApp as _generateApp, assertNoCircularPluginDependencies, clearPluginSourceCache, createApp, invalidateAppStructure } from './app.ts'
import { checkForExternalConfigurationFiles } from './external-config-files.ts'
import { createChangedFileFilter } from './template-dependencies.ts'
import { BuildInputsPlugin, cleanupCaches, getVueHash, recordBundlerInputs, replaceRestoredBuildId } from './cache.ts'
import { clearParseCache } from './utils/parse.ts'
import type { Nuxt, NuxtBuilder, NuxtHooks } from 'nuxt/schema'

export function build (nuxt: Nuxt): Promise<void> {
  return nuxt.runWithContext(() => buildNuxt(nuxt))
}

async function buildNuxt (nuxt: Nuxt): Promise<void> {
  const builderPromise = nuxt.options._prepare ? undefined : resolveBuilder(nuxt)
  builderPromise?.catch(() => {})

  const tsConfigsPromise = ensureGeneratedTsConfigs(nuxt)
  tsConfigsPromise.catch(() => {})

  nuxt._perf?.startPhase('app:generate')
  const app = createApp(nuxt)
  nuxt.apps.default = app

  let closing = false
  const writes = new Set<Promise<unknown>>()
  const track = async <T> (run: () => Promise<T>) => {
    if (closing) { return }
    const p = run()
    writes.add(p)
    try { await p } finally { writes.delete(p) }
  }
  try {
    await _generateApp(nuxt, app)
  } catch (error) {
    await tsConfigsPromise.catch(() => {})
    throw error
  }
  nuxt._perf?.endPhase('app:generate')

  await tsConfigsPromise

  if (!nuxt.options.dev && !nuxt.options._prepare) {
    try {
      await assertNoCircularPluginDependencies(nuxt, app.plugins)
    } finally {
      clearPluginSourceCache(nuxt)
    }
  }

  const builder = await builderPromise

  if (nuxt.options.dev) {
    const generateApp = debounce(() => _generateApp(nuxt, app), undefined, { leading: true })
    nuxt.hook('close', async () => {
      closing = true
      generateApp.cancel()
      await Promise.allSettled(writes)
    })
    nuxt.hook('builder:watch', async (event, relativePath) => {
      const path = resolve(nuxt.options.srcDir, relativePath)
      if (isIgnored(path, undefined, nuxt)) {
        return
      }

      if (event !== 'change') {
        invalidateAppStructure(nuxt)
      }

      // Unset mainComponent and errorComponent if app or error component is changed
      if (event === 'add' || event === 'unlink') {
        for (const dirs of getLayerDirectories(nuxt)) {
          const relativePath = relative(dirs.app, path)
          if (/^app\./i.test(relativePath)) {
            app.mainComponent = undefined
            break
          }
          if (/^error\./i.test(relativePath)) {
            app.errorComponent = undefined
            break
          }
        }
      }

      // Recompile app templates
      if (event === 'change' && app.templates.length) {
        const filter = createChangedFileFilter(nuxt, app, path)
        if (!filter) { return }
        await track(() => _generateApp(nuxt, app, { filter }))
        return
      }

      await track(() => generateApp())
    })
    nuxt.hook('builder:generateApp', (options) => {
      // Bypass debounce if we are selectively invalidating templates
      if (options) { return track(() => _generateApp(nuxt, app, options)) }
      // An unfiltered request is a request to rebuild everything, including scans
      invalidateAppStructure(nuxt)
      return track(() => generateApp())
    })
    if (nuxt.options.experimental.watcher === 'builder' && builder?.setupWatcher) {
      await builder.setupWatcher(nuxt)
    } else {
      if (nuxt.options.experimental.watcher === 'builder') {
        buildDiagnostics.NUXT_B1020()
      }
      await watch(nuxt)
    }
  }

  const cache = isBuildCacheEnabled(nuxt)
    ? await getVueHash(nuxt).catch(async (error) => {
        consola.warn('Failed to read the build cache.', error)
        await replaceRestoredBuildId(nuxt)
      })
    : undefined
  if (cache) {
    const { restoreCache, collectCache, collectServerCache, refreshSsrCache, isClientRebuilt, clientCachePlugins } = cache
    const hit = await restoreCache()

    if (hit && useServerBuild(nuxt).buildsSeparately) {
      // `@nuxt/nitro-server` builds nitro from `build:done` in the legacy path
      await nuxt.callHook('build:done')
      await nuxt.callHook('close', nuxt)
      return
    }

    // Registered at the root rather than with `addVitePlugin`, which scopes plugins to the client
    // and ssr environments, where an app-level `buildApp` hook is never called.
    nuxt.options.vite.plugins.push(BuildInputsPlugin(nuxt))
    recordBundlerInputs(nuxt)
    if (!useServerBuild(nuxt).buildsSeparately) {
      // the server builder builds as part of the vite build, so a cache hit still has to run it
      nuxt.options.vite.plugins.push(...clientCachePlugins({ restore: hit }))
    }

    nuxt.hooks.hookOnce('build:done', async () => {
      try {
        await Promise.all([hit && !isClientRebuilt() ? refreshSsrCache() : collectCache(), collectServerCache()])
      } catch (error) {
        consola.warn('Failed to write the build cache.', error)
      }
    })
    nuxt.hooks.hookOnce('close', () => cleanupCaches(nuxt).catch(() => {}))
  }

  await nuxt.callHook('build:before')
  if (nuxt.options._prepare) {
    nuxt.hook('prepare:types', () => nuxt.close())
    return
  }

  if (nuxt.options.dev && !nuxt.options.test) {
    nuxt.hooks.hookOnce('build:done', () => {
      checkForExternalConfigurationFiles()
        .catch(e => buildDiagnostics.NUXT_B1014({ cause: e }))
    })
  }

  nuxt._perf?.startPhase('build:bundle')
  try {
    await builder?.bundle(nuxt)
  } finally {
    if (!nuxt.options.dev) {
      clearParseCache()
    }
  }
  nuxt._perf?.endPhase('build:bundle')

  // release hooks that will never fire again.
  if (!nuxt.options.dev && nuxt.options.experimental.clearBuildHooks) {
    clearBuildHooks(nuxt)
  }

  // allow GC to reclaim any now-unreferenced bundler memory
  if (!nuxt.options.dev && typeof globalThis.gc === 'function') {
    nuxt._perf?.startPhase('build:gc')
    globalThis.gc()
    nuxt._perf?.endPhase('build:gc')
  }

  await nuxt.callHook('build:done')

  if (!nuxt.options.dev) {
    await nuxt.callHook('close', nuxt)
  }
}

const generatedTsConfigs = ['tsconfig.json', 'tsconfig.app.json', 'tsconfig.server.json', 'tsconfig.node.json', 'tsconfig.shared.json']

/**
 * The project `tsconfig.json` references the generated configurations. Tools that
 * resolve them (such as tsconfck, which Vite uses to load compiler options) throw if
 * a referenced project is missing and cache that failure for the lifetime of the
 * process, so a bundler that starts before typegen has run keeps failing until it is
 * restarted.
 *
 * Typegen normally runs before the build, so this only generates types when a
 * referenced configuration is genuinely missing. A stub is not enough: whatever is on
 * disk when the bundler first reads it is the configuration it uses for the rest of
 * the session.
 */
async function ensureGeneratedTsConfigs (nuxt: Nuxt) {
  if (nuxt.options._prepare) { return }
  if (generatedTsConfigs.every(name => existsSync(join(nuxt.options.typesDir || nuxt.options.buildDir, name)))) { return }
  await writeTypes(nuxt).catch(() => {})
}

const watchEvents: Record<EventType, WatchEvent> = {
  create: 'add',
  delete: 'unlink',
  update: 'change',
}

type WatchEvent = 'add' | 'addDir' | 'change' | 'unlink' | 'unlinkDir'

function onWatchEvent (watcher: FSWatcher, callback: (event: WatchEvent, path: string) => void) {
  watcher.on('all', (event, path) => {
    if (event !== 'all' && event !== 'ready' && event !== 'error' && event !== 'raw') {
      callback(event, normalize(path))
    }
  })
}

async function watch (nuxt: Nuxt) {
  if (nuxt.options.experimental.watcher === 'parcel') {
    const success = await createParcelWatcher(nuxt)
    if (success) { return }
  }

  if (!await ensureDependencyInstalled('chokidar', {
    rootDir: nuxt.options.rootDir,
    searchPaths: nuxt.options.modulesDir,
    from: import.meta.url,
  })) {
    buildDiagnostics.NUXT_B1041({ installCommand: await getAddDependencyCommand('chokidar', nuxt.options.rootDir, { dev: true }) })
    return
  }

  const { watch: chokidarWatch } = await import('chokidar')
    .catch(() => importModule<typeof import('chokidar')>('chokidar', {
      url: [nuxt.options.rootDir, ...nuxt.options.modulesDir].map(d => directoryToURL(d)),
    }))
  if (nuxt.options.experimental.watcher === 'chokidar') {
    return createWatcher(nuxt, chokidarWatch)
  }

  return createGranularWatcher(nuxt, chokidarWatch)
}

type ChokidarWatch = typeof import('chokidar').watch

function createWatcher (nuxt: Nuxt, chokidarWatch: ChokidarWatch) {
  const isIgnored = createIsScanIgnored(nuxt)

  const layerDirs = getLayerDirectories(nuxt)
  const paths: string[] = []
  for (const layer of layerDirs) {
    paths.push(layer.app)
    // Only add server and shared if they're not inside app (avoid double-watching)
    for (const dir of [layer.server, layer.shared]) {
      if (!isWithinDir(dir, layer.app)) {
        paths.push(dir)
      }
    }
  }

  const watcher = chokidarWatch(paths, {
    ...nuxt.options.watchers.chokidar,
    ignoreInitial: true,
    ignored: [isIgnored, /[\\/]node_modules[\\/]/],
  })

  const restartPaths = new Set<string>()
  for (const pattern of nuxt.options.watch) {
    if (typeof pattern !== 'string') { continue }
    const path = resolve(nuxt.options.srcDir, pattern)
    if (!isWithinDir(path, nuxt.options.srcDir)) {
      restartPaths.add(path)
    }
  }

  watcher.add([...restartPaths])

  onWatchEvent(watcher, (event, path) => nuxt.callHook('builder:watch', event, path))

  const disposeRecovery = recoverThrottledChanges(watcher)
  nuxt.hook('close', () => {
    disposeRecovery()
    return watcher?.close()
  })
}

function createGranularWatcher (nuxt: Nuxt, chokidarWatch: ChokidarWatch) {
  const isIgnored = createIsScanIgnored(nuxt)

  if (nuxt.options.debug && nuxt.options.debug.watchers) {
    // eslint-disable-next-line no-console
    console.time('[nuxt] builder:chokidar:watch')
  }

  let pending = 0

  const ignoredDirs = new Set([...nuxt.options.modulesDir, nuxt.options.buildDir])
  const pathsToWatch = resolvePathsToWatch(nuxt)
  for (const dir of pathsToWatch) {
    pending++
    const watcher = chokidarWatch(dir, { ...nuxt.options.watchers.chokidar, ignoreInitial: false, depth: 0, ignored: [isIgnored, /[\\/]node_modules[\\/]/] })
    const watchers: Record<string, FSWatcher> = {}
    const disposers = new Map<string, () => void>()

    onWatchEvent(watcher, (event, path) => {
      if (!pending) {
        nuxt.callHook('builder:watch', event, path)
      }
      if (event === 'unlinkDir' && path in watchers) {
        watchers[path]?.close()
        disposers.get(path)?.()
        disposers.delete(path)
        delete watchers[path]
      }
      if (event === 'addDir' && path !== dir && !ignoredDirs.has(path) && !pathsToWatch.has(path) && !(path in watchers) && !isIgnored(path)) {
        const pathWatcher = watchers[path] = chokidarWatch(path, { ...nuxt.options.watchers.chokidar, ignored: [isIgnored] })
        onWatchEvent(pathWatcher, (event, p) => nuxt.callHook('builder:watch', event, p))
        const disposePathRecovery = recoverThrottledChanges(pathWatcher)
        disposers.set(path, disposePathRecovery)
        nuxt.hook('close', () => {
          disposePathRecovery()
          return pathWatcher?.close()
        })
      }
    })
    const disposeRecovery = recoverThrottledChanges(watcher)
    watcher.on('ready', () => {
      pending--
      if (nuxt.options.debug && nuxt.options.debug.watchers && !pending) {
        // eslint-disable-next-line no-console
        console.timeEnd('[nuxt] builder:chokidar:watch')
      }
    })
    nuxt.hook('close', () => {
      disposeRecovery()
      for (const dispose of disposers.values()) { dispose() }
      disposers.clear()
      return watcher?.close()
    })
  }
}

async function createParcelWatcher (nuxt: Nuxt) {
  const isIgnored = createIsScanIgnored(nuxt)
  if (nuxt.options.debug && nuxt.options.debug.watchers) {
    // eslint-disable-next-line no-console
    console.time('[nuxt] builder:parcel:watch')
  }
  let subscribe: typeof import('@parcel/watcher').subscribe
  try {
    ({ subscribe } = await importModule<typeof import('@parcel/watcher')>('@parcel/watcher', { url: [nuxt.options.rootDir, ...nuxt.options.modulesDir].map(d => directoryToURL(d)) }))
  } catch {
    buildDiagnostics.NUXT_B1015({ installCommand: await getAddDependencyCommand('@parcel/watcher', nuxt.options.rootDir, { dev: true }) })
    return false
  }
  try {
    const pathsToWatch = resolvePathsToWatch(nuxt, { parentDirectories: true })
    for (const dir of pathsToWatch) {
      if (!await isDirectory(dir)) { continue }
      const subscription = await subscribe(dir, (err, events) => {
        if (err) { return }
        for (const event of events) {
          if (isIgnored(event.path)) { continue }
          nuxt.callHook('builder:watch', watchEvents[event.type], normalize(event.path))
        }
      }, {
        ignore: [
          ...getScanIgnorePatterns(nuxt),
          'node_modules',
        ],
      })
      nuxt.hook('close', () => subscription.unsubscribe())
    }
    if (nuxt.options.debug && nuxt.options.debug.watchers) {
      // eslint-disable-next-line no-console
      console.timeEnd('[nuxt] builder:parcel:watch')
    }
    return true
  } catch {
    buildDiagnostics.NUXT_B1016()
    return false
  }
}

async function resolveBuilder (nuxt: Nuxt): Promise<NuxtBuilder> {
  nuxt._perf?.startPhase('builder:import')
  const source = typeof nuxt.options.builder === 'string'
    ? await loadBuilder(nuxt, nuxt.options.builder)
    : nuxt.options.builder
  let preloadPromise: Promise<unknown> | undefined
  if ('preload' in source && typeof source.preload === 'function') {
    try {
      preloadPromise = Promise.resolve(source.preload())
    } catch (error) {
      preloadPromise = Promise.reject(error)
    }
    preloadPromise.catch(() => {})
  }
  nuxt._perf?.endPhase('builder:import')

  // Wrap `bundle` so the `build:error` hook fires for any builder, including
  // user-supplied ones, without each caller having to remember to do it.
  return {
    ...source,
    async bundle (nuxt) {
      try {
        await preloadPromise
        await source.bundle(nuxt)
      } catch (error: any) {
        await nuxt.callHook('build:error', error)
        throw error
      }
    },
  }
}

export async function loadBuilder (nuxt: Nuxt, builder: string): Promise<NuxtBuilder> {
  // importModule below resolves with these extensions, so the probe has to as well
  const installed = !!resolveModulePath(builder, { from: [new URL(import.meta.url), directoryToURL(nuxt.options.rootDir)], extensions: DEFAULT_JS_FILE_EXTENSIONS, try: true })
  try {
    return await importBuilder(nuxt, builder)
  } catch (err) {
    throw buildDiagnostics.NUXT_B1017({
      builder,
      installed,
      error: err instanceof Error ? err.message : String(err),
      installCommand: await getAddDependencyCommand(builder, nuxt.options.rootDir, { dev: true }),
      cause: err,
    }, { method: 'error' })
  }
}

export function importBuilder (nuxt: Nuxt, builder: string): Promise<NuxtBuilder> {
  // prefer our own dependency tree before walking up from rootDir
  if (builder === '@nuxt/vite-builder') {
    return import(builder)
  }
  return importModule(builder, { url: [new URL(import.meta.url), directoryToURL(nuxt.options.rootDir)] })
}

const hooksToClear: Array<keyof NuxtHooks> = [
  // config-phase hooks that fire before the build starts
  'vite:extend',
  'vite:extendConfig',
  'vite:configResolved',
  'vite:compiled',
  'webpack:config',
  'webpack:configResolved',
  'webpack:compile',
  'webpack:compiled',
  'webpack:change',
  'webpack:error',
  'webpack:done',
  'webpack:progress',
  'rspack:config',
  'rspack:configResolved',
  'rspack:compile',
  'rspack:compiled',
  'rspack:change',
  'rspack:error',
  'rspack:done',
  'rsbuild:config',
  'rsbuild:compile',
  'rsbuild:compiled',
  // manifest hook - fires after build
  'build:manifest',
  // builder hooks
  'builder:watch',
  'builder:generateApp',
  'app:templatesGenerated',
]

function clearBuildHooks (nuxt: Nuxt): void {
  for (const name of hooksToClear) {
    nuxt.hooks.clearHook(name)
  }
}

export function resolvePathsToWatch (nuxt: Nuxt, opts: { parentDirectories?: boolean } = {}): Set<string> {
  const isIgnored = createIsIgnored(nuxt)
  const pathsToWatch = new Set<string>()
  for (const dirs of getLayerDirectories(nuxt)) {
    if (!isIgnored(dirs.app)) {
      pathsToWatch.add(dirs.app)
    }
    // Only add server and shared if they're not inside app (avoid double-watching)
    for (const dir of [dirs.server, dirs.shared]) {
      if (!isIgnored(dir) && !isWithinDir(dir, dirs.app)) {
        pathsToWatch.add(dir)
      }
    }
  }
  for (const pattern of nuxt.options.watch) {
    if (typeof pattern !== 'string') { continue }
    const path = opts?.parentDirectories
      ? join(dirname(resolve(nuxt.options.srcDir, pattern)), '')
      : resolve(nuxt.options.srcDir, pattern)
    let shouldAdd = true
    for (const w of [...pathsToWatch]) {
      if (isWithinDir(path, w)) {
        shouldAdd = false
      } else if (isWithinDir(w, path)) {
        pathsToWatch.delete(w)
      }
    }
    if (shouldAdd) {
      pathsToWatch.add(path)
    }
  }
  return pathsToWatch
}
