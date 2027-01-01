import { existsSync, promises as fsp, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import process from 'node:process'
import { performance } from 'node:perf_hooks'
import { dirname, join, resolve } from 'pathe'
import { defu } from 'defu'
import { Diagnostic } from 'nostics'
import { findPath, getLayerDirectories, normalizePlugin, normalizeTemplate, resolveFiles, resolvePath, runWithNuxtContext } from '@nuxt/kit'
import { buildDiagnostics, pageDiagnostics, pluginDiagnostics, trackPendingTemplate } from '@nuxt/kit/internal'

import { linkToAlias, logger } from '../utils.ts'
import * as defaultTemplates from './templates.ts'
import { getNameFromPath, hasSuffix, uniqueBy } from './utils/index.ts'
import type { ExtractedPluginMeta, PluginBuildMode } from './plugins/plugin-metadata.ts'
import { extractMetadata, orderMap, reportMetadataFallback } from './plugins/plugin-metadata.ts'
import type { Nuxt, NuxtApp, NuxtPlugin, NuxtTemplate, ResolvedNuxtTemplate } from 'nuxt/schema'

export function createApp (nuxt: Nuxt, options: Partial<NuxtApp> = {}): NuxtApp {
  return defu(options, {
    dir: nuxt.options.srcDir,
    extensions: nuxt.options.extensions,
    plugins: [],
    components: [],
    templates: [],
  } as unknown as NuxtApp) as NuxtApp
}

const structureVersions = new WeakMap<Nuxt, number>()
const resolvedStructureVersions = new WeakMap<NuxtApp, number>()

/**
 * Version of the app's file structure, bumped whenever a file is added to or removed
 * from a watched directory. Scans whose result depends only on which files exist
 * (layouts, middleware, plugins, components) can be reused while it is unchanged.
 *
 * While it is unchanged, `app:resolve` and `components:extend` are not re-run in dev.
 * Modules whose contributions depend on state other than the file tree should call
 * `updateTemplates()` with no filter to force a full re-resolution.
 */
export function getAppStructureVersion (nuxt: Nuxt): number {
  return structureVersions.get(nuxt) ?? 0
}

export function invalidateAppStructure (nuxt: Nuxt): void {
  structureVersions.set(nuxt, getAppStructureVersion(nuxt) + 1)
}

const postTemplates = new Set([
  defaultTemplates.clientPluginTemplate.filename,
  defaultTemplates.serverPluginTemplate.filename,
  defaultTemplates.pluginsDeclaration.filename,
  defaultTemplates.nuxtConfigTemplate.filename,
])

// some of these report problems with the app as they render, so `nuxt prepare` still renders them all
const defaultFilenames = new Set(Object.values(defaultTemplates).map(template => template.filename))

interface GenerateOptions {
  filter?: (template: ResolvedNuxtTemplate<any>) => boolean
  /** Compile the templates the app already has without resolving it again, and throw if one cannot be compiled. */
  recompile?: boolean
}

export function generateApp (nuxt: Nuxt, app: NuxtApp, options: GenerateOptions = {}) {
  return runWithNuxtContext(nuxt, () => generateAppInContext(nuxt, app, options))
}

async function generateAppInContext (nuxt: Nuxt, app: NuxtApp, { recompile = false, ...options }: GenerateOptions) {
  const generateStart = performance.now()
  let resolvedAt = generateStart
  let scannedAt = generateStart

  if (!recompile) {
    await resolveApp(nuxt, app)
    resolvedAt = performance.now()

    app.templates = Object.values(defaultTemplates).concat(nuxt.options.build.templates)

    await nuxt.callHook('app:templates', app)
    scannedAt = performance.now()

    app.templates = app.templates.map(tmpl => normalizeTemplate(tmpl, nuxt.options.buildDir))
  }

  // compile plugins first as they are needed within the nuxt.vfs
  // in order to annotate templated plugins
  const filteredTemplates: Record<'pre' | 'post', Array<ResolvedNuxtTemplate<any>>> = {
    pre: [],
    post: [],
  }

  for (const template of app.templates as Array<ResolvedNuxtTemplate<any>>) {
    if (options.filter && !options.filter(template)) { continue }
    const key = template.filename && postTemplates.has(template.filename) ? 'post' : 'pre'
    filteredTemplates[key].push(template)
  }

  const templateContext = { nuxt, app }

  const writes: Array<() => void> = []
  const dirs = new Set<string>()
  const changedTemplates: Array<ResolvedNuxtTemplate<any>> = []
  const errors: unknown[] = []
  const FORWARD_SLASH_RE = /\//g
  const debug = nuxt.options.debug && nuxt.options.debug.templates
  const writeTemplates = debug === 'write'
  const debugTemplates = !!debug && !writeTemplates
  const skipUnusedTemplates = nuxt.options._prepare && !nuxt.options.dev && !writeTemplates
  // metadata is extracted from the contents of templated plugins
  const pluginSources = new Set(app.plugins.map(plugin => plugin.src))
  async function processTemplate (template: ResolvedNuxtTemplate) {
    const fullPath = template.dst || resolve(nuxt.options.buildDir, template.filename!)
    const start = performance.now()
    const oldContents = nuxt.vfs[fullPath]
    // `nuxt prepare` never bundles; an empty entry still lets path resolution find the virtual file
    const isUnused = skipUnusedTemplates && !template.write && !defaultFilenames.has(template.filename) && !pluginSources.has(fullPath)
    const contents = isUnused
      ? ''
      : await trackPendingTemplate(template.filename!, () => compileTemplate(template, templateContext)).catch((e) => {
          // already-coded template failures (e.g. B1002/B1003) were reported in `compileTemplate`
          if (!(e instanceof Diagnostic)) {
            buildDiagnostics.NUXT_B1001({ filename: template.filename!, src: template.src, cause: e })
          }
          throw e
        })

    template.modified = oldContents !== contents
    if (template.modified) {
      nuxt.vfs[fullPath] = contents

      const aliasPath = '#build/' + template.filename
      nuxt.vfs[aliasPath] = contents

      // In case a non-normalized absolute path is called for on Windows
      if (process.platform === 'win32') {
        nuxt.vfs[fullPath.replace(FORWARD_SLASH_RE, '\\')] = contents
      }

      changedTemplates.push(template)
    }

    if (debugTemplates) {
      logger.info(`Compiled \`${linkToAlias(fullPath, nuxt)}\` in ${Math.round((performance.now() - start) * 100) / 100}ms`)
    }

    if (template.modified && (template.write || writeTemplates) && !matchesDisk(fullPath, contents)) {
      dirs.add(dirname(fullPath))
      writes.push(() => writeFileSync(fullPath, contents, 'utf8'))
      if (debugTemplates) {
        logger.info(`Writing \`${template.filename}\` to \`${linkToAlias(fullPath, nuxt)}\``)
      }
    }
  }

  const compileStart = performance.now()
  const pluginSourceCache = new Map<string, Promise<string>>()
  pluginSourceCaches.set(nuxt, pluginSourceCache)
  try {
    for (const templates of [filteredTemplates.pre, filteredTemplates.post]) {
      if (debugTemplates) {
        // one at a time, so each reported time covers only that template
        for (const template of templates) {
          await processTemplate(template).catch(error => errors.push(error))
        }
      } else {
        await Promise.all(templates.map(template => processTemplate(template).catch(error => errors.push(error))))
      }
    }
  } finally {
    if (nuxt.options.dev || nuxt.options._prepare || recompile) {
      pluginSourceCaches.delete(nuxt)
    }
  }
  if (recompile && errors.length) {
    throw errors[0]
  }
  const compileTime = performance.now() - compileStart

  if (!debugTemplates && compileTime > 500) {
    logger.info(`Generating templates took ${Math.round(compileTime)}ms. Set \`debug: { templates: true }\` to see how long each template took.`)
  }

  // Write template files in single synchronous step to avoid (possible) additional
  // runtime overhead of cascading HMRs from vite/webpack
  for (const dir of dirs) {
    mkdirSync(dir, { recursive: true })
  }
  for (const write of writes) {
    write()
  }

  if (debugTemplates) {
    logger.info(`Generated app in ${Math.round(performance.now() - generateStart)}ms (resolve ${Math.round(resolvedAt - generateStart)}ms, scan ${Math.round(scannedAt - resolvedAt)}ms, compile ${Math.round(performance.now() - scannedAt)}ms), ${changedTemplates.length} template(s) changed`)
  }

  if (changedTemplates.length) {
    await nuxt.callHook('app:templatesGenerated', app, changedTemplates, options)
  }
}

/**
 * On a fresh start the in-memory comparison always reports a template as
 * modified, so check the file we are about to overwrite: an unchanged
 * `buildDir` keeps its mtimes stable for anything downstream that caches
 * against them.
 */
function matchesDisk (path: string, contents: string) {
  if (!existsSync(path)) { return false }
  try {
    return readFileSync(path, 'utf8') === contents
  } catch {
    return false
  }
}

/** @internal */
async function compileTemplate<T> (template: NuxtTemplate<T>, ctx: { nuxt: Nuxt, app: NuxtApp, utils?: unknown }) {
  delete ctx.utils

  if (template.src) {
    try {
      return await fsp.readFile(template.src, 'utf-8')
    } catch (err) {
      throw buildDiagnostics.NUXT_B1002({ src: template.src, cause: err }, { method: 'error' })
    }
  }
  if (template.getContents) {
    return template.getContents({ ...ctx, options: template.options! })
  }

  throw buildDiagnostics.NUXT_B1003({}, { method: 'error' })
}

export async function resolveApp (nuxt: Nuxt, app: NuxtApp) {
  // In dev, re-globbing every layer on each save is pure overhead unless a file has
  // been added or removed since the last resolution.
  const version = getAppStructureVersion(nuxt)
  if (nuxt.options.dev && resolvedStructureVersions.get(app) === version) { return }

  const layerDirs = getLayerDirectories(nuxt)
  const reversedLayerDirs = layerDirs.toReversed()
  const extensionGlob = nuxt.options.extensions.join(',')

  const [
    mainComponent,
    rootComponent,
    errorComponent,
    layoutFilesPerLayer,
    middlewareFilesPerLayer,
    pluginFilesPerLayer,
    appConfigPaths,
  ] = await Promise.all([
    app.mainComponent ? Promise.resolve(app.mainComponent) : findPath(layerDirs.flatMap(d => [join(d.app, 'App'), join(d.app, 'app')])),
    app.rootComponent ? Promise.resolve(app.rootComponent) : findPath(['~/app.root', resolve(nuxt.options.appDir, 'components/nuxt-root.vue')]),
    app.errorComponent ? Promise.resolve(app.errorComponent) : findPath(layerDirs.map(d => join(d.app, 'error'))),
    Promise.all(layerDirs.map(dirs => resolveFiles(dirs.appLayouts, `**/*{${extensionGlob}}`))),
    Promise.all(reversedLayerDirs.map(dirs => resolveFiles(dirs.appMiddleware, [`*{${extensionGlob}}`, `*/index{${extensionGlob}}`]))),
    Promise.all(reversedLayerDirs.map(dirs => resolveFiles(dirs.appPlugins, [`*{${extensionGlob}}`, `*/index{${extensionGlob}}`]))),
    Promise.all(layerDirs.map(dirs => findPath(join(dirs.app, 'app.config')))),
  ])

  app.mainComponent = mainComponent || resolve(nuxt.options.appDir, 'components/welcome.vue')
  app.rootComponent = rootComponent
  app.errorComponent = errorComponent ?? resolve(nuxt.options.appDir, 'components/nuxt-error-page.vue')

  const layouts: NuxtApp['layouts'] = {}
  for (let i = 0; i < layerDirs.length; i++) {
    const dirs = layerDirs[i]!
    for (const file of layoutFilesPerLayer[i]!) {
      const name = getNameFromPath(file, dirs.appLayouts)
      if (!name) {
        // Ignore files like `~/layouts/index.vue` which end up not having a name at all
        pageDiagnostics.NUXT_B4009({ file: linkToAlias(file, nuxt) })
        continue
      }
      layouts[name] ||= { name, file }
    }
  }

  // Resolve middleware/ from all config layers, layers first
  let middleware: NuxtApp['middleware'] = []
  for (let i = 0; i < reversedLayerDirs.length; i++) {
    const dirs = reversedLayerDirs[i]!
    for (const file of middlewareFilesPerLayer[i]!) {
      const name = getNameFromPath(file, dirs.appMiddleware)
      if (!name) {
        // Ignore files like `~/middleware/index.vue` which end up not having a name at all
        pageDiagnostics.NUXT_B4010({ file: linkToAlias(file, nuxt) })
        continue
      }
      middleware.push({ name, path: file, global: hasSuffix(file, '.global') })
    }
  }

  const reversedLayers = nuxt.options._layers.slice().reverse()
  // Resolve plugins, first extended layers and then base
  let plugins: NuxtApp['plugins'] = []
  for (let i = 0; i < reversedLayerDirs.length; i++) {
    const config = reversedLayers[i]!.config
    plugins.push(...[
      ...(config.plugins || []),
      ...pluginFilesPerLayer[i]!,
    ].map(plugin => normalizePlugin(plugin as NuxtPlugin)))
  }

  // Add back plugins not specified in layers or user config
  for (const p of nuxt.options.plugins.toReversed()) {
    const plugin = normalizePlugin(p)
    if (!plugins.some(p => p.src === plugin.src)) {
      plugins.unshift(plugin)
    }
  }

  // Normalize and de-duplicate plugins and middleware
  const [resolvedMiddleware, resolvedPlugins] = await Promise.all([
    resolvePaths(nuxt, middleware.toReversed(), 'path'),
    resolvePaths(nuxt, plugins, 'src'),
  ])
  middleware = uniqueBy(resolvedMiddleware, 'name').reverse()
  plugins = uniqueBy(resolvedPlugins, 'src')

  const configs: NuxtApp['configs'] = appConfigPaths.filter((p): p is string => Boolean(p))

  Object.assign(app, { middleware, plugins, configs, layouts })

  await nuxt.callHook('app:resolve', app)

  // Normalize and de-duplicate plugins, middleware and app configs
  app.middleware = uniqueBy(await resolvePaths(nuxt, app.middleware, 'path'), 'name')
  app.plugins = uniqueBy(await resolvePaths(nuxt, app.plugins, 'src'), 'src')
  app.configs = [...new Set(app.configs)]

  // committed only once resolution has fully succeeded, so a throwing `app:resolve`
  // hook doesn't leave a partially resolved app cached for subsequent rebuilds
  resolvedStructureVersions.set(app, version)
}

function resolvePaths<Item extends Record<string, any>> (nuxt: Nuxt, items: Item[], key: { [K in keyof Item]: Item[K] extends string ? K : never }[keyof Item]) {
  return Promise.all(items.map(async (item) => {
    if (!item[key]) { return item }
    return {
      ...item,
      [key]: await resolvePath(item[key], {
        alias: nuxt.options.alias,
        extensions: nuxt.options.extensions,
        fallbackToOriginal: true,
        virtual: true,
      }),
    }
  }))
}

const IS_TSX = /\.[jt]sx$/

export type AnnotatedPlugin = NuxtPlugin & ExtractedPluginMeta

const NODE_MODULES_RE = /[\\/]node_modules[\\/]/
const reportedMetadataFallbacks = new WeakMap<Nuxt, Map<string, unknown>>()
const pluginSourceCaches = new WeakMap<Nuxt, Map<string, Promise<string>>>()

export function clearPluginSourceCache (nuxt: Nuxt): void {
  pluginSourceCaches.delete(nuxt)
}

export async function annotatePlugins (nuxt: Nuxt, plugins: NuxtPlugin[]): Promise<AnnotatedPlugin[]> {
  const _plugins: AnnotatedPlugin[] = []
  const reported = reportedMetadataFallbacks.get(nuxt) || new Map<string, unknown>()
  reportedMetadataFallbacks.set(nuxt, reported)
  const sourceCache = pluginSourceCaches.get(nuxt)
  const reportFallback = async (plugin: NuxtPlugin, reason: unknown) => {
    if (reported.get(plugin.src) === reason) { return }
    reported.set(plugin.src, reason)
    if (!(nuxt.options.debug && nuxt.options.debug.modules) && NODE_MODULES_RE.test(await fsp.realpath(plugin.src).catch(() => plugin.src))) { return }
    reportMetadataFallback(linkToAlias(plugin.src, nuxt), reason)
  }
  const readSource = (src: string): Promise<string> => {
    if (src in nuxt.vfs) {
      return Promise.resolve(nuxt.vfs[src]!)
    }
    if (sourceCache) {
      let pending = sourceCache.get(src)
      if (!pending) {
        pending = fsp.readFile(src, 'utf-8').catch((err) => {
          sourceCache.delete(src)
          throw err
        })
        sourceCache.set(src, pending)
      }
      return pending
    }
    return fsp.readFile(src, 'utf-8')
  }
  const sources = await Promise.all(plugins.map(plugin =>
    readSource(plugin.src!).then(
      code => ({ code, error: undefined }),
      error => ({ code: undefined, error }),
    ),
  ))
  for (let i = 0; i < plugins.length; i++) {
    const plugin = plugins[i]!
    const entry = sources[i]!
    if (entry.error !== undefined) {
      _plugins.push({ ...plugin, _metaUnknown: true })
      await reportFallback(plugin, entry.error)
      continue
    }
    try {
      const meta = extractMetadata(entry.code!, IS_TSX.test(plugin.src) ? 'tsx' : 'ts')
      _plugins.push({ ...meta, ...plugin })
      if (meta._metaUnknown) {
        await reportFallback(plugin, meta)
      }
    } catch (e) {
      _plugins.push({ ...plugin, _metaUnknown: true })
      await reportFallback(plugin, e)
    }
  }

  return _plugins.sort((a, b) => (a.order ?? orderMap.default) - (b.order ?? orderMap.default))
}

/**
 * Throw if plugins depend on each other in a cycle in the client or server build.
 */
export async function assertNoCircularPluginDependencies (nuxt: Nuxt, plugins: NuxtPlugin[]): Promise<void> {
  const annotated = await annotatePlugins(nuxt, plugins)
  for (const excludedMode of ['client', 'server'] as const) {
    breakCircularDependencies(annotated.filter(plugin => plugin.mode !== excludedMode), (cycle) => {
      throw pluginDiagnostics.NUXT_B2009(cycle, { method: 'error' })
    })
  }
}

/**
 * Reorder `order`-sorted plugins so each plugin's `dependsOn` entries appear earlier in the array.
 * The original (order-sorted) sequence is preserved as the stable tiebreaker. Unknown dependency
 * names are ignored to match the runtime resolver. Cycles are removed beforehand by
 * `breakCircularDependencies`; any plugin still pending after the walk is emitted in its original
 * position.
 */
export function sortPluginsByDependsOn<T extends AnnotatedPlugin> (plugins: T[]): T[] {
  const known = new Set<string>()
  for (const plugin of plugins) {
    if (plugin.name) { known.add(plugin.name) }
  }

  const emitted = new Set<string>()
  const result: T[] = []
  const pending: T[] = []

  const tryEmit = (plugin: T): boolean => {
    const deps = plugin.dependsOn
    if (deps) {
      for (const dep of deps) {
        if (known.has(dep) && !emitted.has(dep)) { return false }
      }
    }
    result.push(plugin)
    if (plugin.name) { emitted.add(plugin.name) }
    return true
  }

  const flushPending = () => {
    let progressed = true
    while (progressed) {
      progressed = false
      for (let i = 0; i < pending.length;) {
        if (tryEmit(pending[i]!)) {
          pending.splice(i, 1)
          progressed = true
        } else {
          i++
        }
      }
    }
  }

  for (const plugin of plugins) {
    if (!tryEmit(plugin)) {
      pending.push(plugin)
    } else {
      flushPending()
    }
  }

  // Any leftover entries are part of a cycle (or transitively depend on one).
  // Preserve their original relative order.
  for (const plugin of pending) {
    result.push(plugin)
  }

  return result
}

export function filterPluginDependencies<T extends AnnotatedPlugin> (plugins: T[], options: { warn?: boolean, mode?: PluginBuildMode, allPlugins?: AnnotatedPlugin[] } = {}): T[] {
  // A plugin with dynamic metadata may provide a name we cannot see at build time.
  // In that case keep the complete graph so the runtime resolver can handle it
  // conservatively, but still emit the dev-time warnings: cross-environment
  // dependencies are never bundled for this build regardless of what the dynamic
  // plugin provides.
  const filter = !plugins.some(plugin => plugin._metaUnknown)

  const pluginNames = new Set(plugins.map(plugin => plugin.name))
  const allPluginNames = new Set((options.allPlugins || plugins).map(plugin => plugin.name))
  const result = plugins.map((plugin) => {
    if (!plugin.dependsOn?.some(name => !pluginNames.has(name))) {
      return plugin
    }

    const missing = plugin.dependsOn.filter(name => !pluginNames.has(name))
    if (options.warn) {
      const unavailable = options.mode ? missing.filter(name => allPluginNames.has(name)) : []
      const unregistered = options.mode ? missing.filter(name => !allPluginNames.has(name)) : missing
      if (unavailable.length && options.mode) {
        pluginDiagnostics.NUXT_B2012({ name: plugin.name!, dependencies: unavailable, mode: options.mode })
      }
      if (unregistered.length) {
        pluginDiagnostics.NUXT_B2008({ name: plugin.name!, missing: unregistered.join(', ') })
      }
    }

    if (!filter) {
      return plugin
    }

    return {
      ...plugin,
      dependsOn: plugin.dependsOn.filter(name => pluginNames.has(name)),
    }
  })

  return filter ? result : plugins
}

export type PluginCapability = 'dependsOn' | 'parallel' | 'hasHooks' | 'hasEnv'

/**
 * Whether any plugin may use a capability, so the runtime can skip the code paths for it otherwise.
 * Plugins with metadata unknown at build time may use any capability.
 */
export function hasPluginCapability (plugins: Array<{ dependsOn?: string[], parallel?: boolean, hasHooks?: boolean, hasEnv?: boolean, _metaUnknown?: boolean }>, capability: PluginCapability): boolean {
  return plugins.some((plugin) => {
    const value = plugin[capability]
    return plugin._metaUnknown || (Array.isArray(value) ? value.length > 0 : !!value)
  })
}

interface CircularDependency { cycle: string, name: string, dependency: string }

/**
 * Remove the `dependsOn` entries that close a cycle, walking plugins in order, so the remaining
 * dependencies can always be resolved.
 */
export function breakCircularDependencies<T extends AnnotatedPlugin> (plugins: T[], onCycle: (cycle: CircularDependency) => void = cycle => pluginDiagnostics.NUXT_B2009(cycle)): T[] {
  // a name is resolved once any plugin with that name has run
  const names = new Set(plugins.flatMap(plugin => plugin.name ? [plugin.name] : []))
  const resolved = new Set<string>()
  const blocked = new Set(plugins.keys())
  let progressed = true
  while (progressed) {
    progressed = false
    for (const index of blocked) {
      const plugin = plugins[index]!
      if (plugin.dependsOn?.some(name => names.has(name) && !resolved.has(name))) { continue }
      blocked.delete(index)
      if (plugin.name) { resolved.add(plugin.name) }
      progressed = true
    }
  }
  if (!blocked.size) { return plugins }

  const byName = new Map<string, number>()
  for (const index of blocked) {
    const name = plugins[index]!.name
    if (name && !resolved.has(name) && !byName.has(name)) { byName.set(name, index) }
  }

  const result = [...plugins]
  const done = new Set<number>()
  const stack: number[] = []
  const visit = (index: number) => {
    stack.push(index)
    const plugin = result[index]!
    for (const dependency of plugin.dependsOn || []) {
      const target = byName.get(dependency)
      if (target === undefined || done.has(target)) { continue }
      const position = stack.indexOf(target)
      if (position === -1) {
        visit(target)
        continue
      }
      const cycle = [...stack.slice(position), target].map(i => result[i]!.name)
      onCycle({ cycle: cycle.join(' -> '), name: plugin.name!, dependency })
      result[index] = { ...result[index]!, dependsOn: result[index]!.dependsOn!.filter(name => name !== dependency) }
    }
    stack.pop()
    done.add(index)
  }
  for (const index of blocked) {
    if (!done.has(index)) { visit(index) }
  }
  return result
}
