import { isAbsolute, resolve } from 'pathe'
import { withTrailingSlash } from 'ufo'
import { normalizeModuleTranspilePath, resolveFiles, resolveModuleWithOptions } from '@nuxt/kit'
import type { Nuxt, NuxtModule } from '@nuxt/schema'
import escapeStringRegexp from 'escape-string-regexp'

export const addModuleTranspiles = (nuxt: Nuxt) => {
  // Try to sanitize modules to better match imports
  const transpile: RegExp[] = []
  for (const t of nuxt.options.build.transpile) {
    if (t instanceof Function) {
      continue
    }
    if (typeof t === 'string') {
      transpile.push(new RegExp(escapeStringRegexp(t)))
    } else {
      transpile.push(t)
    }
  }

  for (const m of [...nuxt.options.modules, ...nuxt.options._modules]) {
    const mod = typeof m === 'string' ? m : Array.isArray(m) ? m[0] : m.src
    if (typeof mod !== 'string') {
      continue
    }
    const path = normalizeModuleTranspilePath(mod)
    // Automatically add used modules to the transpile
    if (!transpile.some(t => t.test(path))) {
      nuxt.options.build.transpile.push(path)
    }
  }
}

/**
 * Collect the modules to install: each layer's `modules` and `modules/` directory (extended
 * layers first, the project last), then modules added to `nuxt.options` after config loading.
 */
export async function resolveModules (nuxt: Nuxt) {
  const modules = new Map<string | NuxtModule, Record<string, any>>()
  const paths = new Set<string>()
  const resolvedModulePaths = new Set<string>()
  // `modules` keys a layer's module by its resolved path, so the definitions seen are tracked apart
  const registeredModules = new Set<string | NuxtModule>()

  const register = (module: Parameters<typeof resolveModuleWithOptions>[0], skipRegistered: boolean, layerDir?: string) => {
    const resolvedModule = resolveModuleWithOptions(module, nuxt, layerDir && withTrailingSlash(layerDir))
    if (!resolvedModule || (skipRegistered && registeredModules.has(resolvedModule.module)) || (resolvedModule.resolvedPath && resolvedModulePaths.has(resolvedModule.resolvedPath))) {
      return
    }
    // install an extended layer's module by the path it resolves to from that layer, as the bare
    // name would later resolve from the project and Nuxt first and could pick another version
    const key = layerDir && typeof resolvedModule.module === 'string' && resolvedModule.resolvedPath && isAbsolute(resolvedModule.resolvedPath)
      ? resolvedModule.resolvedPath
      : resolvedModule.module
    modules.set(key, resolvedModule.options)
    registeredModules.add(resolvedModule.module)
    const path = resolvedModule.resolvedPath || resolvedModule.module
    if (typeof path === 'string') {
      resolvedModulePaths.add(path)
    }
  }

  for (const config of nuxt.options._layers.map(layer => layer.config).reverse()) {
    const layerDir = config.rootDir === nuxt.options.rootDir ? undefined : config.rootDir
    for (const module of config.modules ?? []) {
      register(module, false, layerDir)
    }

    const modulesDir = resolve(config.srcDir, (config.rootDir === nuxt.options.rootDir ? nuxt.options.dir : config.dir)?.modules || 'modules')
    const layerModules = await resolveFiles(modulesDir, [
      `*{${nuxt.options.extensions.join(',')}}`,
      `*/index{${nuxt.options.extensions.join(',')}}`,
    ])

    for (const module of layerModules) {
      paths.add(module)
      if (!modules.has(module)) {
        modules.set(module, {})
      }
    }
  }

  for (const module of [...nuxt.options.modules, ...nuxt.options._modules]) {
    register(module, true)
  }

  return {
    paths,
    resolvedModulePaths,
    modules,
  }
}
