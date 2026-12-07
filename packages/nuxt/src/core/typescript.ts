import { existsSync } from 'node:fs'
import { dirname, isAbsolute, join, relative, resolve } from 'pathe'
import { defu } from 'defu'
import { genImport, genString } from 'knitwork'
import { resolveModulePath } from 'exsolve'
import { readPackageJSON, resolvePackageJSON } from 'pkg-types'
import { addTemplate, addTypeTemplate, directoryToURL, getLayerDirectories, resolveTypePaths } from '@nuxt/kit'
import type { ResolveTypePathsOptions } from '@nuxt/kit'
import type { Nuxt } from 'nuxt/schema'

import { pkgDir } from '../dirs.ts'
import { findVitePlusConfig } from './external-config-files.ts'
import { buildServerRoutes, collectPageRoutes, collectServerRoutes, emitServerRoutesModule, resolveServerRoutes } from './utils/server-routes.ts'

const builderEnvTypes = new Map<string, string>([
  // defaults from `builder` based on package name
  ['@nuxt/rsbuild-builder', '@rsbuild/core/types'],
  ['@nuxt/rspack-builder', '@rsbuild/core/types'],
  ['@nuxt/vite-builder', 'vite/client'],
  ['@nuxt/webpack-builder', 'webpack/module'],
  // simpler overrides from `typescript.builder`
  ['rsbuild', '@rsbuild/core/types'],
  ['rspack', '@rsbuild/core/types'],
  ['vite', 'vite/client'],
  ['webpack', 'webpack/module'],
  // default 'merged' builder environment for module authors
  ['shared', '@nuxt/schema/builder-env'],
])

const nightlies = new Map(['nitropack', 'nitro', 'h3', 'nuxt', '@nuxt/schema', '@nuxt/kit'].map(pkg => [pkg, `${pkg}-nightly`]))

const JS_EXTENSION_RE = /\.(m|c)?js$/

const DECLARATION_RE = /\.d\.[cm]?ts$/

function declaredDeclaration (value: unknown): string | undefined {
  if (typeof value === 'string') {
    return DECLARATION_RE.test(value) ? value : undefined
  }
  if (Array.isArray(value)) {
    return value.map(declaredDeclaration).find(Boolean)
  }
  if (value && typeof value === 'object') {
    return Object.values(value as Record<string, unknown>).map(declaredDeclaration).find(Boolean)
  }
  return undefined
}

function rootExport (exports: unknown): unknown {
  if (!exports || typeof exports !== 'object' || Array.isArray(exports)) {
    return exports
  }
  const entries = exports as Record<string, unknown>
  return Object.keys(entries).some(key => key.startsWith('.')) ? entries['.'] : exports
}

/**
 * The declaration file to reference for a builder package, resolved from `rootDir` so that it is the
 * copy the project installed. Referencing the package by name instead leaves TypeScript to resolve
 * it again, possibly in another mode or to another copy.
 */
export async function resolveBuilderDeclaration (id: string, rootDir: string): Promise<string | undefined> {
  const pkgPath = await resolvePackageJSON(id, { parent: rootDir }).catch(() => null)
  const pkg = pkgPath ? await readPackageJSON(pkgPath).catch(() => null) : null
  const dir = pkgPath && dirname(pkgPath)

  for (const declared of [pkg?.types, pkg?.typings, declaredDeclaration(rootExport(pkg?.exports))]) {
    if (dir && declared) {
      const declaration = join(dir, declared)
      if (existsSync(declaration)) {
        return declaration
      }
    }
  }

  const entry = resolveModulePath(id, {
    from: directoryToURL(rootDir),
    conditions: ['types', 'import', 'require'],
    try: true,
  })
  if (!entry) {
    return
  }
  if (DECLARATION_RE.test(entry)) {
    return entry
  }
  const sibling = JS_EXTENSION_RE.test(entry) ? entry.replace(JS_EXTENSION_RE, '.d.$1ts') : ''
  return sibling && existsSync(sibling) ? sibling : undefined
}

export function setupTypes (nuxt: Nuxt) {
  // The compiler emits the route tree, an exact-match table for the fully static paths, the path
  // union as source and accessors specialised to this route set. It is a module rather than an
  // ambient declaration because the accessors are type aliases, which cannot be reached through
  // interface augmentation; the app layer imports them from `#build/server-routes`.
  addTemplate({
    filename: 'server-routes.d.ts',
    // the routes come from the server builder's own scan, so only a page change (where pages are
    // part of the schema) can affect the output
    dependsOn: nuxt.options.experimental.strictRouteTypes === 'isomorphic' ? ['pages'] : [],
    getContents: async ({ app, nuxt }) => {
      // handler specifiers are relative to the emitted file, at the root of the build directory
      const emittedFrom = nuxt.options.buildDir
      const { routes, requestTypes } = await resolveServerRoutes(nuxt)

      // under `'isomorphic'` the pages the Vue router serves are part of the route set: nitro does
      // not know about the renderer, so a page's path is otherwise invisible and would be rejected
      const pages = nuxt.options.experimental.strictRouteTypes === 'isomorphic'
        ? buildServerRoutes(collectServerRoutes(collectPageRoutes(app.pages || [])), emittedFrom)
            .map(route => ({ ...route, metadata: { GET: { responseType: 'string' } } }))
        : []

      return emitServerRoutesModule({
        routes: buildServerRoutes(routes, emittedFrom, requestTypes),
        pages,
        requestTypes,
        strict: nuxt.options.experimental.strictRouteTypes !== false,
      })
    },
  })

  // the shared context gets an empty route set, so it does not load server handlers
  addTemplate({
    filename: 'types/shared-server-routes.d.ts',
    dependsOn: [],
    getContents: () => emitServerRoutesModule({ routes: [], strict: false }),
  })

  addTypeTemplate({
    filename: 'types/nitro-layouts.d.ts',
    dependsOn: [],
    getContents: ({ app }) => [
      `export type LayoutKey = ${Object.keys(app.layouts).map(name => genString(name)).join(' | ') || 'string'}`,
      ...['@nuxt/schema', 'nuxt/schema'].flatMap(module => [
        `declare module '${module}' {`,
        '  interface AppRouteRulesExtensions {',
        '    appLayout?: LayoutKey | false',
        '  }',
        '  interface RouteRuleConfigExtensions {',
        '    appLayout?: LayoutKey | false',
        '  }',
        '}',
      ]),
    ].join('\n'),
  }, { nuxt: true, nitro: true, node: true })

  if (nuxt.options.typescript.builder !== false) {
    const overrideEnv = nuxt.options.typescript.builder && builderEnvTypes.get(nuxt.options.typescript.builder)
    // a custom builder object gets no environment types
    const defaultEnv = typeof nuxt.options.builder === 'string' && builderEnvTypes.get(nuxt.options.builder)
    const environmentTypes = overrideEnv || defaultEnv

    if (environmentTypes) {
      nuxt.options.typescript.hoist.push(environmentTypes)
      addTypeTemplate({
        filename: 'types/builder-env.d.ts',
        dependsOn: [],
        getContents: () => genImport(environmentTypes),
      }, {
        nuxt: true,
        nitro: nuxt.options.builder === '@nuxt/vite-builder' && environmentTypes === 'vite/client',
      })
    }
  }

  let paths: Record<string, [string]> | undefined
  let nodePaths: Record<string, [string]> | undefined
  let serverBuilderReference: { path: string } | { types: string } | undefined
  /**
   * A server builder declares the augmentations it contributes (`ServerTypes`, `ServerRoutes`,
   * `RuntimeConfig`, …) from an `./augments` subpath export, which is referenced on its own so
   * the declarations reach the shared environment without pulling in the builder's own types.
   * Builders without that export are referenced by package name.
   */
  const getServerBuilderReference = () => {
    const builder = nuxt.options.server.builder
    // only a package can have an `augments` subpath or be referenced by name
    if (serverBuilderReference || typeof builder !== 'string' || isAbsolute(builder) || builder.startsWith('.')) {
      return serverBuilderReference
    }
    const augments = resolveModulePath(`${builder}/augments`, {
      from: [import.meta.url, directoryToURL(nuxt.options.rootDir)],
      try: true,
    })
    const declaration = augments?.replace(JS_EXTENSION_RE, (_, modifier = '') => `.d.${modifier}ts`)
    serverBuilderReference = declaration && existsSync(declaration)
      ? { path: declaration }
      : { types: builder }
    return serverBuilderReference
  }

  const buildPath = (path: string) => ({ path: resolve(nuxt.options.buildDir, path) })

  nuxt.hook('prepare:types', async (opts) => {
    opts.references.push(buildPath('types/plugins.d.ts'))
    if (nuxt.options.typescript.shim) {
      opts.references.push(buildPath('types/vue-shim.d.ts'))
    }
    opts.references.push(
      buildPath('types/build.d.ts'),
      buildPath('types/app.config.d.ts'),
      buildPath('types/runtime-config.d.ts'),
      { types: 'nuxt/app' },
    )

    opts.nodeReferences.push(
      buildPath('types/modules.d.ts'),
      buildPath('types/runtime-config.d.ts'),
      buildPath('types/shared-app.config.d.ts'),
      { types: 'nuxt' },
      { path: resolveModulePath('@nuxt/vite-builder', { from: import.meta.url }).replace('.mjs', '.d.mts') },
    )
    const builder = nuxt.options.builder
    if (typeof builder === 'string' && builder !== '@nuxt/vite-builder' && !isAbsolute(builder) && !builder.startsWith('.')) {
      const declaration = await resolveBuilderDeclaration(builder, nuxt.options.rootDir)
      if (declaration) {
        opts.nodeReferences.push({ path: declaration })
      }
    }

    const serverBuilderReference = getServerBuilderReference()
    if (serverBuilderReference) {
      opts.references.push(serverBuilderReference)
      opts.nodeReferences.push(serverBuilderReference)
      if ('path' in serverBuilderReference) {
        opts.sharedReferences.push(serverBuilderReference)
      }
    }

    opts.sharedReferences.push(
      buildPath('types/runtime-config.d.ts'),
      buildPath('types/shared-app.config.d.ts'),
      buildPath('types/shared-imports.d.ts'),
    )

    // resolutions for types that might be obscured with shamefully-hoist=false
    paths ||= await resolveTypescriptPaths(nuxt)
    // The `node` environment resolves as `nodenext`, which will not follow a substitution that
    // names a directory, so its packages are resolved to the entry file itself.
    nodePaths ||= await resolveTypescriptPaths(nuxt, { entry: true })
    opts.tsConfig.compilerOptions = defu(opts.tsConfig.compilerOptions, { paths: { ...paths } })
    opts.nodeTsConfig.compilerOptions = defu(opts.nodeTsConfig.compilerOptions, { paths: { ...nodePaths } })
    // required for the server builder's augmentations (referenced above)
    opts.nodeTsConfig.compilerOptions!.paths!['#app/types'] ||= [resolve(nuxt.options.appDir, 'types')]
    opts.sharedTsConfig.compilerOptions = defu(opts.sharedTsConfig.compilerOptions, { paths: { ...paths } })
    opts.sharedTsConfig.compilerOptions!.paths!['#build/server-routes'] ||= [resolve(nuxt.options.buildDir, 'types/shared-server-routes.d.ts')]
    // bundler-resolved, so it takes the same substitutions as the app
    opts.serverTsConfig.compilerOptions = defu(opts.serverTsConfig.compilerOptions, { paths: { ...paths } })
    // required for the generated route types, which `serverFetch` resolves against
    opts.serverTsConfig.compilerOptions!.paths!['#app/types'] ||= [resolve(nuxt.options.appDir, 'types')]

    const typesDir = nuxt.options.typesDir || nuxt.options.buildDir
    for (const dir of new Set([nuxt.options.rootDir, nuxt.options.workspaceDir])) {
      const vitePlusConfig = await findVitePlusConfig(dir)
      if (vitePlusConfig) {
        opts.nodeTsConfig.include ||= []
        opts.nodeTsConfig.include.push(relative(typesDir, vitePlusConfig))
      }
    }

    for (const dirs of getLayerDirectories(nuxt)) {
      const declaration = join(dirs.root, 'index.d.ts')
      if (existsSync(declaration)) {
        opts.references.push({ path: declaration })
        opts.nodeReferences.push({ path: declaration })
        opts.sharedReferences.push({ path: declaration })
      }
    }
  })

  nuxt.hook('nitro:prepare:types', (opts) => {
    opts.references.push(buildPath('types/shared-app.config.d.ts'), buildPath('types/runtime-config.d.ts'))

    const serverBuilderReference = getServerBuilderReference()
    if (serverBuilderReference) {
      opts.references.push(serverBuilderReference)
    }
  })
}

const NESTED_PKG_RE = /^[^@]+\//
async function resolveTypescriptPaths (nuxt: Nuxt, options?: ResolveTypePathsOptions): Promise<Record<string, [string]>> {
  nuxt.options.typescript.hoist ||= []

  const packagesToResolve: string[] = []
  const nightlyAliases = new Map<string, string>() // nightly -> original

  for (const pkg of nuxt.options.typescript.hoist) {
    const [_pkg = pkg] = NESTED_PKG_RE.test(pkg) ? pkg.split('/') : [pkg]
    const nightly = nightlies.get(_pkg)

    // packages in `package.json` can be resolved by TypeScript itself
    if (nuxt._dependencies?.has(_pkg) && !nightly) { continue }

    if (nightly) {
      const nightlyPkg = pkg.replace(_pkg, nightly)
      packagesToResolve.push(nightlyPkg)
      nightlyAliases.set(nightlyPkg, pkg)
    }

    packagesToResolve.push(pkg)
  }

  // these types must come from the copies `nuxt` resolves, not from a copy hoisted to the project root
  const nuxtOwnedPackages = packagesToResolve.filter(pkg => pkg === 'nuxt' || pkg.startsWith('nuxt/') || pkg.startsWith('@nuxt/'))
  const resolved = [
    ...await resolveTypePaths(nuxtOwnedPackages, [pkgDir, ...nuxt.options.modulesDir], options),
    ...await resolveTypePaths(packagesToResolve.filter(pkg => !nuxtOwnedPackages.includes(pkg)), nuxt.options.modulesDir, options),
  ]

  const paths: Record<string, [string]> = {}
  const nightlyResolved = new Set<string>()

  for (const [pkg, path] of resolved) {
    const original = nightlyAliases.get(pkg)
    if (original) {
      paths[original] = [path]
      paths[pkg] = [path]
      nightlyResolved.add(original)
    } else if (!nightlyResolved.has(pkg)) {
      paths[pkg] = [path]
    }
  }

  // a single module identity keeps `nuxt/schema` and `@nuxt/schema` augmentations merged
  if (paths['@nuxt/schema']) {
    paths['nuxt/schema'] = paths['@nuxt/schema']
  }

  return paths
}
