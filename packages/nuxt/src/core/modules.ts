import { resolve } from 'pathe'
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

type ModuleDefinition = Parameters<typeof resolveModuleWithOptions>[0]

const getSpecifier = (definition: ModuleDefinition) => Array.isArray(definition) ? definition[0] : definition

/**
 * Find the modules an extended layer has its own copy of, as the path the declared name resolves to
 * from the project mapped to the path of the layer's copy. The highest priority declaration wins, so
 * a module the project declares itself is left out.
 */
function resolveLayerCopies (nuxt: Nuxt) {
  const copies = new Map<string, string>()
  const layers = nuxt.options._layers.map(layer => layer.config).filter(config => config.rootDir !== nuxt.options.rootDir).reverse()

  // `nuxt.options.modules` merges every layer, so what the layers do not account for is the project's
  const projectModules = nuxt.options.modules.map(getSpecifier)
  for (const module of layers.flatMap(config => config.modules ?? [])) {
    const index = projectModules.indexOf(getSpecifier(module))
    if (index !== -1) {
      projectModules.splice(index, 1)
    }
  }

  for (const { rootDir, modules = [] } of layers) {
    for (const specifier of modules.map(getSpecifier)) {
      if (typeof specifier !== 'string' || specifier.startsWith('.')) {
        continue
      }
      const path = resolveModuleWithOptions(specifier, nuxt)?.resolvedPath
      const layerPath = resolveModuleWithOptions(specifier, nuxt, withTrailingSlash(rootDir))?.resolvedPath
      if (path && layerPath) {
        copies.set(path, layerPath)
      }
    }
  }

  for (const specifier of projectModules) {
    const path = typeof specifier === 'string' && resolveModuleWithOptions(specifier, nuxt)?.resolvedPath
    if (path) {
      copies.delete(path)
    }
  }

  return copies
}

/**
 * Collect the modules to install: each layer's `modules` and `modules/` directory (extended
 * layers first, the project last), then modules added to `nuxt.options` after config loading.
 */
export async function resolveModules (nuxt: Nuxt) {
  const modules = new Map<string | NuxtModule, Record<string, any>>()
  const paths = new Set<string>()
  const resolvedModulePaths = new Set<string>()

  const register = (module: ModuleDefinition, skipRegistered: boolean) => {
    const resolvedModule = resolveModuleWithOptions(module, nuxt)
    if (!resolvedModule || (skipRegistered && modules.has(resolvedModule.module)) || (resolvedModule.resolvedPath && resolvedModulePaths.has(resolvedModule.resolvedPath))) {
      return
    }
    modules.set(resolvedModule.module, resolvedModule.options)
    const path = resolvedModule.resolvedPath || resolvedModule.module
    if (typeof path === 'string') {
      resolvedModulePaths.add(path)
    }
  }

  for (const config of nuxt.options._layers.map(layer => layer.config).reverse()) {
    for (const module of config.modules ?? []) {
      register(module, false)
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

  const modulePaths = new Map<string, string>()
  const layerCopies = resolveLayerCopies(nuxt)
  const selectedPaths = new Map<string, string>()
  for (const module of [...modules.keys()]) {
    const path = typeof module === 'string' && resolveModuleWithOptions(module, nuxt)?.resolvedPath
    if (typeof module !== 'string' || !path) {
      continue
    }
    const selectedPath = layerCopies.get(path) || path
    if (selectedPath !== path) {
      modulePaths.set(module, selectedPath)
      resolvedModulePaths.delete(path)
      resolvedModulePaths.add(selectedPath)
    }

    const first = selectedPaths.get(selectedPath)
    if (!first || !(modulePaths.has(first) || modulePaths.has(module))) {
      selectedPaths.set(selectedPath, module)
      continue
    }
    // selecting the layer's copy made two declarations load the same file, which would run it twice.
    // As in `register`, the options of the first one apply
    const [kept, dropped] = modulePaths.has(first) ? [first, module] : [module, first]
    modules.set(kept, modules.get(first)!)
    modules.delete(dropped)
    if (modulePaths.delete(dropped)) {
      // a module depending on the dropped name would otherwise install the project's copy
      resolvedModulePaths.add(path)
    }
    selectedPaths.set(selectedPath, kept)
  }

  return {
    paths,
    resolvedModulePaths,
    modulePaths,
    modules,
  }
}
