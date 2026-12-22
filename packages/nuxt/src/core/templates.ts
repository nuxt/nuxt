import { existsSync } from 'node:fs'
import { genArrayFromRaw, genDynamicImport, genExport, genImport, genObjectFromRawEntries, genSafeVariableName, genString } from 'knitwork'
import { dirname, isAbsolute, join, relative, resolve } from 'pathe'
import escapeRE from 'escape-string-regexp'
import { hash } from 'ohash'
import { camelCase } from 'scule'
import { filename, reverseResolveAlias } from 'pathe/utils'
import { runWithNuxtContext, tryUseNitro } from '@nuxt/kit'
import { bundlerDiagnostics, getRuntimeConfigSchema, isBuildCacheEnabled, isGeneratedPayloadRouteRule, isWithinDir, pageDiagnostics, resolveBuildId, resolvePackageDeclaration, runtimeConfigSchemaToType, useServerBuild } from '@nuxt/kit/internal'
import type { Nitro } from 'nitropack/types'
import { resolveModulePath } from 'exsolve'

import { annotatePlugins, breakCircularDependencies, filterPluginDependencies, hasPluginCapability, sortPluginsByDependsOn } from './app.ts'
import type { PluginCapability } from './app.ts'
import { setPluginDependenciesForMode } from './plugins/plugin-metadata.ts'
import { EXTENSION_RE } from './utils/index.ts'
import { VALID_MANIFEST_KEYS, getRouteRulesMatching, reportChangedRouteRuleKeys } from './utils/route-rules.ts'
import type { RouteRulesRouter } from './utils/route-rules.ts'
import { findRouterOptionsFileDefining } from '../pages/router-options.ts'
import { resolveServerBuilderPackage } from './server.ts'
import { resolveNuxtIslandPath } from '../islands-v2/module.ts'
import { isIslandsV2 } from '../islands-v2/options.ts'
import { distDir } from '../dirs.ts'
import type { Nuxt, NuxtApp, NuxtOptions, NuxtTemplate } from 'nuxt/schema'

const defuPath = resolveModulePath('defu', { try: true, from: import.meta.url }) ?? 'defu'
const ufoPath = resolveModulePath('ufo', { try: true, from: import.meta.url }) ?? 'ufo'

export const vueShim: NuxtTemplate = {
  filename: 'types/vue-shim.d.ts',
  dependsOn: [],
  getContents: ({ nuxt }) => {
    if (!nuxt.options.typescript.shim) {
      return ''
    }

    return [
      'declare module \'*.vue\' {',
      '  import { DefineComponent } from \'vue\'',
      '  const component: DefineComponent<{}, {}, any>',
      '  export default component',
      '}',
    ].join('\n')
  },
}

// TODO: Use an alias
export const appComponentTemplate: NuxtTemplate = {
  filename: 'app-component.mjs',
  dependsOn: [],
  getContents: ctx => genExport(ctx.app.mainComponent!, ['default']),
}
// TODO: Use an alias
export const rootComponentTemplate: NuxtTemplate = {
  filename: 'root-component.mjs',
  dependsOn: [],
  // TODO: fix upstream in vite - this ensures that vite generates a module graph for islands
  // but should not be necessary (and has a warmup performance cost). See https://github.com/nuxt/nuxt/pull/24584.
  getContents: ctx => (ctx.nuxt.options.dev ? 'import \'#build/components.islands\';\n' : '') + genExport(ctx.app.rootComponent!, ['default']),
}
// TODO: Use an alias
export const errorComponentTemplate: NuxtTemplate = {
  filename: 'error-component.mjs',
  dependsOn: [],
  getContents: ctx => genExport(ctx.app.errorComponent!, ['default']),
}
export const islandRendererTemplate: NuxtTemplate = {
  filename: 'island-renderer.mjs',
  dependsOn: [],
  getContents (ctx) {
    if (!shouldEnableComponentIslands(ctx.nuxt, ctx.app)) {
      return 'const IslandRenderer = () => null\nexport default IslandRenderer'
    }

    const islandRenderer = resolve(ctx.nuxt.options.appDir, 'components/island-renderer')
    return [
      'import { defineAsyncComponent } from \'vue\'',
      `const IslandRenderer = import.meta.server ? defineAsyncComponent(() => ${genDynamicImport(islandRenderer, { wrapper: false })}.then(r => r.default || r)) : () => null`,
      'export default IslandRenderer',
    ].join('\n')
  },
}
export const nuxtIslandTemplate: NuxtTemplate = {
  filename: 'nuxt-island.mjs',
  dependsOn: [],
  getContents: ctx => genExport(resolveNuxtIslandPath(ctx.nuxt), ['default']),
}
export const islandSlotsClientTemplate: NuxtTemplate = {
  filename: 'island-slots.client.mjs',
  dependsOn: [],
  getContents: () => 'export const renderIslandSlots = () => null',
}
export const islandSlotsServerTemplate: NuxtTemplate = {
  filename: 'island-slots.server.mjs',
  dependsOn: [],
  getContents: ctx => ctx.nuxt.options.experimental.componentIslands
    ? genExport(resolve(distDir, 'islands-v2/runtime/utils/render-island-slots'), ['renderIslandSlots'])
    : 'export const renderIslandSlots = () => null',
}
export const islandSsrClientTemplate: NuxtTemplate = {
  filename: 'island-ssr.client.mjs',
  dependsOn: [],
  getContents: () => 'export const prerenderRoutes = () => {}\nexport const useRequestFetch = () => undefined',
}
export const islandSsrServerTemplate: NuxtTemplate = {
  filename: 'island-ssr.server.mjs',
  dependsOn: [],
  getContents: ctx => ctx.nuxt.options.experimental.componentIslands
    ? genExport(resolve(distDir, 'app/composables/ssr'), ['prerenderRoutes', 'useRequestFetch'])
    : 'export const prerenderRoutes = () => {}\nexport const useRequestFetch = () => undefined',
}
// TODO: Use an alias
export const testComponentWrapperTemplate: NuxtTemplate = {
  filename: 'test-component-wrapper.mjs',
  dependsOn: [],
  getContents: (ctx) => {
    // bundlers that cannot resolve a fully dynamic import (webpack, rspack, rsbuild) need a static map of
    // the files that may be requested. Vite resolves the import at request time, and a map would
    // pull every component into the dev module graph, which leaks their styles into the CSS the
    // dev server reports for a request.
    const needsComponentMap = ctx.nuxt.options.builder === '@nuxt/webpack-builder' || ctx.nuxt.options.builder === '@nuxt/rspack-builder' || ctx.nuxt.options.builder === '@nuxt/rsbuild-builder'
    if (!ctx.nuxt.options.test || !ctx.nuxt.options.dev || !needsComponentMap) {
      return genExport(resolve(ctx.nuxt.options.appDir, 'components/test-component-wrapper'), ['default'])
    }

    const paths = new Set<string>()
    for (const component of ctx.app.components) {
      if (!component._raw) {
        paths.add(component.filePath)
      }
    }
    return [
      genImport(resolve(ctx.nuxt.options.appDir, 'components/test-component-wrapper'), 'testComponentWrapper'),
      `const componentLoaders = {`,
      ...[...paths].map(path => `  ${JSON.stringify(path)}: () => ${genDynamicImport(path, { wrapper: false })},`),
      `}`,
      `export default url => testComponentWrapper(url, componentLoaders)`,
    ].join('\n')
  },
}

export const cssTemplate: NuxtTemplate = {
  filename: 'css.mjs',
  dependsOn: [],
  getContents: ctx => ctx.nuxt.options.css.map(i => genImport(i)).join('\n'),
}

const PLUGIN_TEMPLATE_RE = /_(?:45|46|47)/g
function createPluginTemplate (mode: 'client' | 'server'): NuxtTemplate {
  const excludedMode = mode === 'client' ? 'server' : 'client'
  return {
    filename: `plugins.${mode}.mjs`,
    dependsOn: ['plugins'],
    async getContents ({ nuxt, app }) {
      // in dev, plugins for the other mode are annotated too, for the cross-mode dependency warning
      const allPlugins = await annotatePlugins(nuxt, app.plugins.filter(p => nuxt.options.dev || p.mode !== excludedMode))
      const plugins = sortPluginsByDependsOn(breakCircularDependencies(filterPluginDependencies(allPlugins.filter(p => p.mode !== excludedMode), { warn: nuxt.options.dev, mode, allPlugins })))
      setPluginDependenciesForMode(nuxt, mode, plugins)
      const exports: string[] = []
      const imports: string[] = []
      for (const plugin of plugins) {
        // `buildDir` can move between builds, which must not rename a plugin the build cache compares
        const path = isBuildCacheEnabled(nuxt) && isWithinDir(plugin.src, nuxt.options.buildDir)
          ? '#build/' + relative(nuxt.options.buildDir, plugin.src)
          : relative(nuxt.options.rootDir, plugin.src)
        const variable = genSafeVariableName(filename(plugin.src) || path).replace(PLUGIN_TEMPLATE_RE, '_') + '_' + hash(path).replace(/-/g, '_')
        exports.push(variable)
        imports.push(genImport(plugin.src, variable))
      }
      return [
        ...imports,
        `export default ${genArrayFromRaw(exports)}`,
      ].join('\n')
    },
  }
}

export const clientPluginTemplate = createPluginTemplate('client')
export const serverPluginTemplate = createPluginTemplate('server')

const TS_RE = /\.[cm]?tsx?$/
const JS_LETTER_RE = /\.(?<letter>[cm])?jsx?$/
export const pluginsDeclaration: NuxtTemplate = {
  filename: 'types/plugins.d.ts',
  dependsOn: ['plugins'],
  getContents: async ({ nuxt, app }) => {
    const EXTENSION_RE = new RegExp(`(?<=\\w)(${nuxt.options.extensions.map(e => escapeRE(e)).join('|')})$`, 'g')

    const typesDir = join(nuxt.options.buildDir, 'types')
    const tsImports: string[] = []
    const pluginNames: string[] = []

    function exists (path: string) {
      return app.templates.some(t => t.write && path === t.dst) || existsSync(path)
    }

    for (const plugin of await annotatePlugins(nuxt, app.plugins.filter(plugin => !plugin._skipTypes))) {
      if (plugin.name) {
        pluginNames.push(`'${plugin.name}'`)
      }

      const pluginPath = resolve(typesDir, plugin.src)
      const relativePath = relative(typesDir, pluginPath)

      const correspondingDeclaration = pluginPath.replace(JS_LETTER_RE, '.d.$<letter>ts')
      // if `.d.ts` file exists alongside a `.js` plugin, or if `.d.mts` file exists alongside a `.mjs` plugin, we can use the entire path
      if (correspondingDeclaration !== pluginPath && exists(correspondingDeclaration)) {
        tsImports.push(relativePath)
        continue
      }

      // if there is no declaration we only want to remove the extension if it's a TypeScript file
      if (exists(pluginPath)) {
        if (TS_RE.test(pluginPath)) {
          tsImports.push(relativePath.replace(EXTENSION_RE, ''))
          continue
        }
        tsImports.push(relativePath)
      }
    }

    return `// Generated by Nuxt'
import type { Plugin } from '#app'

type Decorate<T extends Record<string, any>> = { [K in keyof T as K extends string ? \`$\${K}\` : never]: T[K] }

type InjectionType<A> = A extends {default: Plugin<infer T>} ? Decorate<T> : unknown

type NuxtAppInjections = \n  ${tsImports.map(p => `InjectionType<typeof ${genDynamicImport(p, { wrapper: false })}>`).join(' &\n  ')}

declare module '#app' {
  interface NuxtApp extends NuxtAppInjections { }

  interface NuxtAppLiterals {
    pluginName: ${pluginNames.join(' | ')}
  }
}

declare module 'vue' {
  interface ComponentCustomProperties extends NuxtAppInjections { }
}

export { }
`
  },
}

const IMPORT_NAME_RE = /\.\w+$/
const GIT_RE = /^git\+/
export const schemaTemplate: NuxtTemplate = {
  filename: 'types/runtime-config.d.ts',
  dependsOn: [],
  getContents: ({ nuxt }) => {
    const schema = getRuntimeConfigSchema(nuxt.options.runtimeConfig, nuxt.options._runtimeConfigSchemas)
    const { public: publicNode, ...privateProperties } = schema.p
    const publicSchema = typeof publicNode === 'object' && 'p' in publicNode ? publicNode : { p: {} }
    const { public: publicConfig, ...privateConfig } = nuxt.options.runtimeConfig

    return [
      `import { RuntimeConfig as UserRuntimeConfig } from 'nuxt/schema'`,
      `interface SharedRuntimeConfig ${runtimeConfigSchemaToType({ p: privateProperties, r: schema.r }, privateConfig)}`,
      `interface SharedPublicRuntimeConfig ${runtimeConfigSchemaToType(publicSchema, publicConfig)}`,
      ...['nuxt/schema', '@nuxt/schema'].flatMap(module => [
        `declare module '${module}' {`,
        `  interface RuntimeConfig extends SharedRuntimeConfig {}`,
        `  interface PublicRuntimeConfig extends SharedPublicRuntimeConfig {}`,
        '}',
      ]),
      `declare module 'vue' {
        interface ComponentCustomProperties {
          $config: UserRuntimeConfig
        }
      }`,
    ].join('\n')
  },
}
export const schemaNodeTemplate: NuxtTemplate = {
  filename: 'types/modules.d.ts',
  dependsOn: [],
  getContents: async ({ nuxt }) => {
    const typesDir = resolve(nuxt.options.buildDir, 'types')
    const relativeRoot = relative(typesDir, nuxt.options.rootDir)
    // The `node` environment resolves as `nodenext` from v5, which will not retry extensions for
    // a path that does not name a file, so a module's own entry has to be named in full.
    const keepExtension = (nuxt.options.future?.compatibilityVersion ?? 4) >= 5
    const moduleExtensions = [...nuxt.options.extensions, '.mjs', '.cjs']
    const getImportName = (name: string) => {
      const specifier = name[0] === '.' ? './' + join(relativeRoot, name) : name
      if (!keepExtension) {
        return specifier.replace(IMPORT_NAME_RE, '')
      }
      if (IMPORT_NAME_RE.test(specifier) || (name[0] !== '.' && !isAbsolute(name))) {
        return specifier
      }
      // A module registered by an aliased or extensionless path is recorded without one
      const absolutePath = resolve(nuxt.options.rootDir, name)
      for (const extension of moduleExtensions) {
        if (existsSync(absolutePath + extension)) {
          return specifier + extension
        }
        if (existsSync(join(absolutePath, 'index' + extension))) {
          return specifier + '/index' + extension
        }
      }
      return specifier
    }

    const getTypeImportName = async (m: NuxtOptions['_installedModules'][number]) => {
      const name = m.entryPath || m.meta.name!
      const resolvedPath = m.resolvedPath
      if (!resolvedPath || !isAbsolute(resolvedPath) || name[0] === '.' || name[0] === '#' || isAbsolute(name)) {
        return
      }
      if (await resolvePackageDeclaration(name, typesDir)) {
        return
      }
      const from = [dirname(resolvedPath), ...(nuxt.options.modulesDir || [])]
      const declaration = await resolvePackageDeclaration(name, from)
        ?? (m.meta.rawPath && m.meta.rawPath !== name && m.meta.rawPath[0] !== '.' && m.meta.rawPath[0] !== '#' && !isAbsolute(m.meta.rawPath)
          ? await resolvePackageDeclaration(m.meta.rawPath, from)
          : undefined)
      if (declaration) {
        const path = relative(typesDir, declaration)
        return isAbsolute(path) ? path : path[0] === '.' ? path : './' + path
      }
    }

    const modules: [configKey: string, importName: string, typeImportName: string, mod: NuxtOptions['_installedModules'][number]][] = []
    for (const m of nuxt.options._installedModules) {
      if (!m.meta || !m.meta.configKey || !m.meta.name) {
        continue
      }
      if (m.meta.name.startsWith('nuxt:') || m.meta.name === 'nuxt-config-schema') {
        continue
      }
      const importName = getImportName(m.entryPath || m.meta.name)
      const typeImportName = await getTypeImportName(m) ?? importName
      modules.push([genString(m.meta.configKey), importName, typeImportName, m])
    }

    const moduleOptionsInterface = (options: { addJSDocTags: boolean, unresolved: boolean }) => [
      ...modules.flatMap(([configKey, importName, typeImportName, mod]) => {
        let link: string | undefined

        // If it's not a local module, provide a link based on its name
        if (!mod.meta?.rawPath) {
          link = `https://www.npmjs.com/package/${importName}`
        }

        if (typeof mod.meta?.docs === 'string') {
          link = mod.meta.docs
        } else if (mod.meta?.repository) {
          if (typeof mod.meta.repository === 'string') {
            link = mod.meta.repository
          } else if (typeof mod.meta.repository === 'object' && 'url' in mod.meta.repository && typeof mod.meta.repository.url === 'string') {
            link = mod.meta.repository.url
          }
          if (link) {
            if (link.startsWith('git+')) {
              link = link.replace(GIT_RE, '')
            }
            if (!link.startsWith('http')) {
              link = 'https://github.com/' + link
            }
          }
        }

        return [
          `    /**`,
          `     * Configuration for \`${importName}\``,
          ...options.addJSDocTags && link ? [`     * @see ${link}`] : [],
          `     */`,
          `    [${configKey}]${options.unresolved ? '?' : ''}: typeof ${genDynamicImport(typeImportName, { wrapper: false })}.default extends NuxtModule<infer O, any, boolean> ? ${options.unresolved ? 'Partial<O>' : 'O'} | false : Record<string, any> | false`,
        ]
      }),
      modules.length > 0 && options.unresolved ? `    modules?: (undefined | null | false | NuxtModule<any> | string | [NuxtModule | string, Record<string, any>] | ${modules.map(([configKey, importName, _typeImportName, mod]) => `[${genString(mod.meta?.rawPath || importName)}, Exclude<NuxtConfig[${configKey}], boolean>]`).join(' | ')})[],` : '',
    ].filter(Boolean)

    const moduleDependencies = modules.flatMap(([_configKey, importName, typeImportName, mod]) => [
      `    [${genString(mod.meta.name || importName)}]?: ModuleDependencyMeta<typeof ${genDynamicImport(typeImportName, { wrapper: false })}.default extends NuxtModule<infer O> ? O | false : Record<string, unknown>> | false`,
    ]).join('\n')

    return [
      'import { NuxtModule, ModuleDependencyMeta } from \'@nuxt/schema\'',
      'declare module \'@nuxt/schema\' {',
      '  interface ModuleDependencies {',
      moduleDependencies,
      '  }',
      '  interface NuxtOptions {',
      ...moduleOptionsInterface({ addJSDocTags: false, unresolved: false }),
      '  }',
      '  interface NuxtConfig {',
      // TypeScript will duplicate the jsdoc tags if we augment it twice
      // So here we only generate tags for `nuxt/schema`
      ...moduleOptionsInterface({ addJSDocTags: false, unresolved: true }),
      '  }',
      '}',
      'declare module \'nuxt/schema\' {',
      '  interface ModuleDependencies {',
      moduleDependencies,
      '  }',
      '  interface NuxtOptions {',
      ...moduleOptionsInterface({ addJSDocTags: true, unresolved: false }),
      '  }',
      '  interface NuxtConfig {',
      ...moduleOptionsInterface({ addJSDocTags: true, unresolved: true }),
      '  }',
      '}',
    ].join('\n')
  },
}

export const layoutTemplate: NuxtTemplate = {
  filename: 'layouts.mjs',
  dependsOn: [],
  getContents ({ app }) {
    const layoutsObject = genObjectFromRawEntries(Object.values(app.layouts).map(({ name, file }) => {
      return [name, `defineAsyncComponent(${genDynamicImport(file, { interopDefault: true })})`]
    }))
    return [
      `import { defineAsyncComponent } from 'vue'`,
      `export default ${layoutsObject}`,
    ].join('\n')
  },
}

export const middlewareTemplate: NuxtTemplate = {
  filename: 'middleware.mjs',
  dependsOn: [],
  getContents ({ app, nuxt }) {
    const globalMiddleware = app.middleware.filter(mw => mw.global)
    const namedMiddleware = app.middleware.filter(mw => !mw.global)
    const alias = nuxt.options.dev ? { ...nuxt?.options.alias || {}, ...strippedAtAliases } : {}
    return [
      ...globalMiddleware.map(mw => genImport(mw.path, genSafeVariableName(mw.name))),
      ...!nuxt.options.dev
        ? [
            `export const globalMiddleware = ${genArrayFromRaw(globalMiddleware.map(mw => genSafeVariableName(mw.name)))}`,
            `export const namedMiddleware = ${genObjectFromRawEntries(namedMiddleware.map(mw => [mw.name, genDynamicImport(mw.path)]))}`,
          ]
        : [
            `const _globalMiddleware = ${genObjectFromRawEntries(globalMiddleware.map(mw => [reverseResolveAlias(mw.path, alias).pop() || mw.path, genSafeVariableName(mw.name)]))}`,
            `for (const path in _globalMiddleware) {`,
            `  Object.defineProperty(_globalMiddleware[path], '_path', { value: path, configurable: true })`,
            `}`,
            `export const globalMiddleware = Object.values(_globalMiddleware)`,
            `const _namedMiddleware = ${genArrayFromRaw(namedMiddleware.map(mw => ({
              name: genString(mw.name),
              path: genString(reverseResolveAlias(mw.path, alias).pop() || mw.path),
              import: genDynamicImport(mw.path),
            })))}`,
            `for (const mw of _namedMiddleware) {`,
            `  const i = mw.import`,
            `  mw.import = () => i().then(r => {`,
            `    Object.defineProperty(r.default || r, '_path', { value: mw.path, configurable: true })`,
            `    return r`,
            `  })`,
            `}`,
            `export const namedMiddleware = Object.fromEntries(_namedMiddleware.map(mw => [mw.name, mw.import]))`,
          ],

    ].join('\n')
  },
}

export const clientConfigTemplate: NuxtTemplate = {
  filename: 'nitro.client.mjs',
  dependsOn: [],
  getContents: ({ nuxt }) => {
    const appId = JSON.stringify(nuxt.options.appId)
    return [
      'export const useRuntimeConfig = () => ',
      (!nuxt.options.future.multiApp
        ? 'window?.__NUXT__?.config || window?.useNuxtApp?.().payload?.config'
        : `window?.__NUXT__?.[${appId}]?.config || window?.useNuxtApp?.(${appId}).payload?.config`)
        || {},
    ].join('\n')
  },
}

/**
 * Serialise the inline app config with primitives replaced by fixed values of the same type, which
 * TypeScript infers identically, so the declaration changes only with the shape of the config.
 */
function serializeAppConfigShape (appConfig: unknown) {
  const toShape = (value: unknown): unknown => {
    if (Array.isArray(value)) {
      const elements = new Map<string, unknown>()
      for (const element of value) {
        const shape = toShape(element)
        elements.set(JSON.stringify(shape), shape)
      }
      return [...elements.values()]
    }
    if (value && typeof value === 'object') {
      return Object.fromEntries(Object.entries(value).map(([key, entry]) => [key, toShape(entry)]))
    }
    switch (typeof value) {
      case 'string': return ''
      case 'number': return 0
      case 'boolean': return false
      default: return value
    }
  }
  return JSON.stringify(toShape(JSON.parse(JSON.stringify(appConfig))), null, 2)
}

const APP_CONFIG_MERGE_TYPES = `type IsAny<T> = 0 extends 1 & T ? true : false

type IsMergeable<T> = T extends readonly any[] | ((...args: any[]) => any) ? false : T extends Record<string, any> ? true : false

type ValueOf<T, K> = K extends keyof T ? T[K] : unknown

type MergedAppConfig<Resolved, Custom> = {
  [K in keyof (Resolved & Custom)]: K extends keyof Custom
    ? unknown extends Custom[K]
      ? ValueOf<Resolved, K>
      : IsAny<Custom[K]> extends true
        ? ValueOf<Resolved, K>
        : IsMergeable<Custom[K]> extends true
            ? IsMergeable<ValueOf<Resolved, K>> extends true
              ? MergedAppConfig<ValueOf<Resolved, K>, Custom[K]>
              : Exclude<Custom[K], undefined>
            : Exclude<Custom[K], undefined>
    : ValueOf<Resolved, K>
}`

export const inlineAppConfigTemplate: NuxtTemplate = {
  filename: 'types/inline-app-config.json',
  dependsOn: [],
  write: true,
  getContents: ({ nuxt }) => serializeAppConfigShape(nuxt.options.appConfig),
}

export const appConfigDeclarationTemplate: NuxtTemplate = {
  filename: 'types/app.config.d.ts',
  dependsOn: [],
  getContents ({ app, nuxt }) {
    const typesDir = join(nuxt.options.buildDir, 'types')
    const configPaths = app.configs.map(path => relative(typesDir, path).replace(EXTENSION_RE, ''))

    return `
import type { AppConfigInput, CustomAppConfig } from 'nuxt/schema'
import type { Defu } from 'defu'
${configPaths.map((id: string, index: number) => `import ${`cfg${index}`} from ${JSON.stringify(id)}`).join('\n')}

declare global {
  const defineAppConfig: <C extends AppConfigInput> (config: C) => C
}

type InlineConfig = typeof import('./inline-app-config.json', { with: { type: 'json' } })
type ResolvedAppConfig = Defu<InlineConfig, [${app.configs.map((_id: string, index: number) => `typeof cfg${index}`).join(', ')}]>
${APP_CONFIG_MERGE_TYPES}

declare module 'nuxt/schema' {
  interface AppConfig extends MergedAppConfig<ResolvedAppConfig, CustomAppConfig> { }
}
declare module '@nuxt/schema' {
  interface AppConfig extends MergedAppConfig<ResolvedAppConfig, CustomAppConfig> { }
}
`
  },
}

// This declaration must not import user `app.config` files: their import graph
// can rely on app auto-imports, which do not exist in the shared, node and
// server programs (https://github.com/nuxt/nuxt/issues/34140).
//
// It augments `SharedAppConfig` rather than `AppConfig` so that it cannot conflict with
// the app-context declaration of `AppConfig`. A program that loads both (a single-project
// `tsconfig.json` covering app and node files, for example) would otherwise merge two
// incompatible declarations of one interface, and `skipLibCheck` makes TypeScript silently
// keep whichever was loaded first (https://github.com/nuxt/nuxt/issues/35996).
export const sharedAppConfigDeclarationTemplate: NuxtTemplate = {
  filename: 'types/shared-app.config.d.ts',
  dependsOn: [],
  getContents () {
    return `
import type { CustomAppConfig } from 'nuxt/schema'

type InlineConfig = typeof import('./inline-app-config.json', { with: { type: 'json' } })
${APP_CONFIG_MERGE_TYPES}

declare module 'nuxt/schema' {
  interface SharedAppConfig extends MergedAppConfig<InlineConfig, CustomAppConfig> { }
}
declare module '@nuxt/schema' {
  interface SharedAppConfig extends MergedAppConfig<InlineConfig, CustomAppConfig> { }
}
`
  },
}

export const appConfigTemplate: NuxtTemplate = {
  filename: 'app.config.mjs',
  dependsOn: [],
  write: true,
  getContents ({ app, nuxt }) {
    return `${app.configs.length
      ? `
import { defuFn } from ${JSON.stringify(defuPath)}
`
      : ''}
const inlineConfig = ${JSON.stringify(nuxt.options.appConfig, null, 2)}

/** client **/
import { _replaceAppConfig } from '#app/config'

// Vite - webpack is handled directly in #app/config
if (import.meta.dev && !import.meta.nitro && import.meta.hot) {
  import.meta.hot.accept((newModule) => {
    if (newModule) {
      _replaceAppConfig(newModule.default)
    }
  })
}
/** client-end **/

${app.configs.map((id: string, index: number) => `import ${`cfg${index}`} from ${JSON.stringify(id)}`).join('\n')}

export default ${app.configs.length ? `/*@__PURE__*/ defuFn(${app.configs.map((_id: string, index: number) => `cfg${index}`).concat(['inlineConfig']).join(', ')})` : 'inlineConfig'}
`
  },
}

export const publicPathTemplate: NuxtTemplate = {
  filename: 'paths.mjs',
  dependsOn: [],
  getContents ({ nuxt }) {
    const buildId = resolveBuildId(nuxt)
    return [
      `import { joinRelativeURL } from ${JSON.stringify(ufoPath)}`,
      !nuxt.options.dev && `import { useRuntimeConfig } from ${JSON.stringify(useServerBuild(nuxt).runtime.runtimeConfig)}`,

      nuxt.options.dev
        ? `const getAppConfig = () => (${JSON.stringify(nuxt.options.app)})`
        : 'const getAppConfig = () => useRuntimeConfig().app',

      `export const buildAssetsDir = ${JSON.stringify(nuxt.options.app.buildAssetsDir)}`,
      `export const buildId = ${JSON.stringify(buildId)}`,
      'export const baseURL = () => getAppConfig().baseURL',

      'const joinBuildAssetsURL = (...path) => joinRelativeURL(publicAssetsURL(), buildAssetsDir, ...path)',
      'const assetsURLs = /* @__PURE__ */ new Map()',
      'export const buildAssetsURL = !import.meta.server ? joinBuildAssetsURL : (...path) => {',
      '  if (path.length !== 1 || typeof path[0] !== "string") { return joinBuildAssetsURL(...path) }',
      '  const base = publicAssetsURL()',
      '  const dir = buildAssetsDir',
      '  const key = base + "\\0" + dir + "\\0" + path[0]',
      '  let url = assetsURLs.get(key)',
      '  if (url === undefined) {',
      '    if (assetsURLs.size >= 1024) { assetsURLs.clear() }',
      '    url = joinRelativeURL(base, dir, path[0])',
      '    assetsURLs.set(key, url)',
      '  }',
      '  return url',
      '}',

      'export const publicAssetsURL = (...path) => {',
      '  const appConfig = getAppConfig()',
      '  const publicBase = appConfig.cdnURL || appConfig.baseURL',
      '  return path.length ? joinRelativeURL(publicBase, ...path) : publicBase',
      '}',

      // On server these are registered directly in packages/nuxt/src/core/runtime/nitro/handlers/renderer.ts
      'if (import.meta.client) {',
      '  globalThis.__buildAssetsURL = buildAssetsURL',
      '  globalThis.__publicAssetsURL = publicAssetsURL',
      '}',
    ].filter(Boolean).join('\n')
  },
}

export const globalPolyfillsTemplate: NuxtTemplate = {
  filename: 'global-polyfills.mjs',
  dependsOn: [],
  getContents () {
    return `
if (!("global" in globalThis)) {
  globalThis.global = globalThis;
}`
  },
}

export const dollarFetchTemplate: NuxtTemplate = {
  filename: 'fetch.server.mjs',
  dependsOn: [],
  getContents ({ nuxt }) {
    // the runtime a server build executes in is the server builder's to provide; one that
    // installs `$fetch` on `globalThis` itself declares no `fetch` module to import from
    const fetchModule = useServerBuild(nuxt).runtime.fetch
    if (fetchModule) {
      return [
        'import { createFetch } from \'ofetch\'',
        'import { baseURL } from \'#internal/nuxt/paths\'',
        `import { fetch } from ${JSON.stringify(fetchModule)}`,
        'if (!globalThis.$fetch) {',
        '  globalThis.$fetch = createFetch({',
        '    fetch,',
        '    baseURL: baseURL()',
        '  })',
        '}',
        'export const $fetch = globalThis.$fetch',
      ].join('\n')
    }
    return [
      'import { $fetch as _$fetch } from \'ofetch\'',
      'import { baseURL } from \'#internal/nuxt/paths\'',
      'if (!globalThis.$fetch) {',
      '  globalThis.$fetch = _$fetch.create({',
      '    baseURL: baseURL()',
      '  })',
      '}',
      'export const $fetch = globalThis.$fetch',
    ].join('\n')
  },
}

// On the client the global is installed when the binding is first read, and the annotation lets a
// bundle in which nothing reads it leave out `ofetch` altogether.
export const dollarFetchClientTemplate: NuxtTemplate = {
  filename: 'fetch.client.mjs',
  dependsOn: [],
  getContents () {
    return [
      'import { $fetch as _$fetch } from \'ofetch\'',
      'import { baseURL } from \'#internal/nuxt/paths\'',
      'export const $fetch = /*#__PURE__*/ (() => globalThis.$fetch ||= _$fetch.create({ baseURL: baseURL() }))()',
    ].join('\n')
  },
}

// injected into client modules that read the `$fetch` global
export const dollarFetchGlobalTemplate: NuxtTemplate = {
  filename: 'fetch-global.mjs',
  dependsOn: [],
  getContents: () => 'import { $fetch } from \'#build/fetch\'\nglobalThis.$fetch ||= $fetch\n',
}

export const dollarFetchCompatTemplate: NuxtTemplate = {
  filename: 'fetch.mjs',
  dependsOn: [],
  getContents: () => 'import { $fetch } from \'#build/fetch\'\nglobalThis.$fetch ||= $fetch\nexport { $fetch }\n',
}

// `#build/fetch-setup` is imported for its side effects as the first import in the app entry.
// On the server it seeds `globalThis.$fetch` before any other module evaluates. A client build
// installs the global only where client code reads it (see `DollarFetchGlobalPlugin`).
export const dollarFetchSetupServerTemplate: NuxtTemplate = {
  filename: 'fetch-setup.server.mjs',
  dependsOn: [],
  getContents: () => 'import \'#build/fetch\'\n',
}

export const dollarFetchSetupClientTemplate: NuxtTemplate = {
  filename: 'fetch-setup.client.mjs',
  dependsOn: [],
  getContents: ({ nuxt }) => nuxt.options.dev || nuxt.options.experimental.globalFetch ? 'import \'#build/fetch-global\'\n' : 'export {}\n',
}

// `#build/render-checkpoint` wraps the page and layout that `<NuxtPage>` and `<NuxtLayout>` render
// when SSR streaming is enabled, so the status of a streamed response can wait for their async setup.
export const renderCheckpointServerTemplate: NuxtTemplate = {
  filename: 'render-checkpoint.server.mjs',
  dependsOn: [],
  getContents ({ nuxt }) {
    const ssrStreaming = nuxt.options.experimental.ssrStreaming
    return typeof ssrStreaming === 'object' && ssrStreaming.enabled
      ? genExport(resolve(nuxt.options.appDir, 'components/render-checkpoint'), [{ name: 'renderCheckpoint', as: 'default' }])
      : 'export default undefined\n'
  },
}

export const renderCheckpointClientTemplate: NuxtTemplate = {
  filename: 'render-checkpoint.client.mjs',
  dependsOn: [],
  getContents: () => 'export default undefined\n',
}

export const renderCheckpointTypeTemplate: NuxtTemplate = {
  filename: 'render-checkpoint.d.ts',
  dependsOn: [],
  getContents: () => 'declare const renderCheckpoint: ((vnode: import(\'vue\').VNode) => import(\'vue\').VNode) | undefined\nexport default renderCheckpoint\n',
}

export const dollarFetchTypeTemplate: NuxtTemplate = {
  filename: 'fetch.d.ts',
  dependsOn: [],
  getContents () {
    return 'export declare const $fetch: import(\'nuxt/app\').TypedFetch\n'
  },
}

function hasActiveComponentIslands (ctx: { nuxt: { options: NuxtOptions }, app: NuxtApp }) {
  return ctx.nuxt.options.experimental.componentIslands && (
    ctx.nuxt.options.experimental.componentIslands !== 'auto' ||
    ctx.app.pages?.some(p => p.mode === 'server') ||
    ctx.app.components?.some(c => c.mode === 'server' && !ctx.app.components!.some(other => other.pascalName === c.pascalName && other.mode === 'client'))
  )
}

function shouldEnableComponentIslands (nuxt: { options: NuxtOptions }, app: NuxtApp) {
  return nuxt.options.experimental.componentIslands && (
    nuxt.options.dev || hasActiveComponentIslands({ nuxt, app })
  )
}

export const nuxtConfigTemplate: NuxtTemplate = {
  filename: 'nuxt.config.mjs',
  // `payloadExtraction` below is derived from nitro route rules, and `defineRouteRules`
  // (`experimental.inlineRouteRules`) extracts those from page sources
  dependsOn: ['plugins', 'pages'],
  async getContents (ctx) {
    const annotatedPlugins = ctx.nuxt.options.dev || ctx.nuxt.options.test
      ? null
      : await annotatePlugins(ctx.nuxt, ctx.app.plugins)
    const pluginsUse = (capability: PluginCapability) => annotatedPlugins ? hasPluginCapability(annotatedPlugins, capability) : true
    const fetchDefaults = {
      ...ctx.nuxt.options.experimental.defaults.useFetch,
      baseURL: undefined,
      headers: undefined,
    }
    const componentIslandsActive = hasActiveComponentIslands(ctx)
    const componentIslands = shouldEnableComponentIslands(ctx.nuxt, ctx.app)
    const nitro = runWithNuxtContext(ctx.nuxt, tryUseNitro) as Nitro | undefined
    const routeRules = nitro ? Object.values(nitro.options.routeRules) : Object.values(ctx.nuxt.options.routeRules || {})
    const hasCachedRoutes = routeRules.some(r => r?.isr || r?.cache)
    const isStatic = nitro ? nitro.options.static : !!ctx.nuxt.options.nitro.static
    const prerenderRoutes = nitro ? nitro.options.prerender.routes : ctx.nuxt.options.prerender.routes
    const payloadExtraction = !!ctx.nuxt.options.experimental.payloadExtraction && (isStatic || hasCachedRoutes || !!prerenderRoutes?.length || routeRules.some(r => r?.prerender))
    return [
      ...Object.entries(ctx.nuxt.options.app).map(([k, v]) => `export const ${camelCase('app-' + k)} = ${JSON.stringify(v)}`),
      `export const renderJsonPayloads = ${!!ctx.nuxt.options.experimental.renderJsonPayloads}`,
      `export const componentIslands = ${componentIslands}`,
      `export const componentIslandsActive = ${componentIslandsActive}`,
      `export const payloadExtraction = ${payloadExtraction}`,
      `export const prefetchPreloadTags = ${!!ctx.nuxt.options.experimental.prefetchPreloadTags}`,
      `export const cookieStore = ${!!ctx.nuxt.options.experimental.cookieStore}`,
      `export const ssrErrorBoundary = ${!!ctx.nuxt.options.experimental.ssrErrorBoundary}`,
      `export const appManifest = ${!!ctx.nuxt.options.experimental.appManifest}`,
      `export const serverPathFallback = ${!!ctx.nuxt.options.experimental.serverPathFallback}`,
      `export const remoteComponentIslands = ${typeof ctx.nuxt.options.experimental.componentIslands === 'object' && ctx.nuxt.options.experimental.componentIslands.remoteIsland}`,
      `export const selectiveClient = ${typeof ctx.nuxt.options.experimental.componentIslands === 'object' && !isIslandsV2(ctx.nuxt.options) && Boolean(ctx.nuxt.options.experimental.componentIslands.selectiveClient)}`,
      `export const devPagesDir = ${ctx.nuxt.options.dev ? JSON.stringify(ctx.nuxt.options.dir.pages) : 'null'}`,
      `export const devRootDir = ${ctx.nuxt.options.dev ? JSON.stringify(ctx.nuxt.options.rootDir) : 'null'}`,
      `export const nuxtLinkDefaults = ${JSON.stringify(ctx.nuxt.options.experimental.defaults.nuxtLink)}`,
      `export const asyncDataDefaults = ${JSON.stringify(ctx.nuxt.options.experimental.defaults.useAsyncData)}`,
      `export const useStateDefaults = ${JSON.stringify(ctx.nuxt.options.experimental.defaults.useState)}`,
      `export const navigateToDefaults = ${JSON.stringify(ctx.nuxt.options.experimental.defaults.navigateTo)}`,
      `export const navigateToRequireExternalForOpen = ${ctx.nuxt.options.future.compatibilityVersion >= 5}`,
      `export const fetchDefaults = ${JSON.stringify(fetchDefaults)}`,
      `export const vueAppRootContainer = ${ctx.nuxt.options.app.rootAttrs.id ? `'#${ctx.nuxt.options.app.rootAttrs.id}'` : `'body > ${ctx.nuxt.options.app.rootTag}'`}`,
      `export const viewTransition = ${ctx.nuxt.options.experimental.viewTransition}`,
      `export const appId = ${JSON.stringify(ctx.nuxt.options.appId)}`,
      `export const outdatedBuildInterval = ${ctx.nuxt.options.experimental.checkOutdatedBuildInterval}`,
      `export const multiApp = ${!!ctx.nuxt.options.future.multiApp}`,
      `export const sharedServerRuntimeConfig = ${typeof ctx.nuxt.options.server.builder !== 'object' && resolveServerBuilderPackage(ctx.nuxt, ctx.nuxt.options.server.builder) === '@nuxt/nitro-v3-server'}`,
      `export const chunkErrorEvent = ${ctx.nuxt.options.experimental.emitRouteChunkError ? ctx.nuxt.options.builder === '@nuxt/vite-builder' ? '"vite:preloadError"' : '"nuxt:preloadError"' : 'false'}`,
      `export const crawlLinks = ${!!nitro?.options.prerender.crawlLinks}`,
      `export const staticRoutes = ${!!ctx.nuxt.options.experimental.staticRoutes}`,
      `export const spaLoadingTemplateOutside = ${ctx.nuxt.options.experimental.spaLoadingTemplateLocation === 'body'}`,
      `export const purgeCachedData = ${!!ctx.nuxt.options.experimental.purgeCachedData}`,
      `export const granularCachedData = ${!!ctx.nuxt.options.experimental.granularCachedData}`,
      `export const stripNeverHydratedData = ${!!ctx.nuxt.options.experimental.stripNeverHydratedData}`,
      `export const pendingWhenIdle = ${!!ctx.nuxt.options.experimental.pendingWhenIdle}`,
      `export const alwaysRunFetchOnKeyChange = ${!!ctx.nuxt.options.experimental.alwaysRunFetchOnKeyChange}`,
      `export const routeTypedFetch = ${!!ctx.nuxt.options.experimental.routeTypedFetch}`,
      `export const asyncCallHook = ${!!ctx.nuxt.options.experimental.asyncCallHook}`,
      `export const clientNodePlaceholder = ${!!ctx.nuxt.options.experimental.clientNodePlaceholder}`,
      `export const tracingChannelNuxt = ${!!(ctx.nuxt.options.tracingChannel && typeof ctx.nuxt.options.tracingChannel === 'object' && ctx.nuxt.options.tracingChannel.nuxt)}`,
      `export const runtimeCompiler = ${!!ctx.nuxt.options.vue.runtimeCompiler}`,
      `export const vapor = ${!!ctx.nuxt.options.vue.vapor}`,
      ctx.nuxt.options.vue.vapor ? `import * as __vue from 'vue'\nexport const rawVaporSlotKey = __vue.rawVaporSlotKey` : `export const rawVaporSlotKey = undefined`,
      `export const hasPluginDependencies = ${pluginsUse('dependsOn')}`,
      `export const hasParallelPlugins = ${pluginsUse('parallel')}`,
      `export const hasPluginHooks = ${pluginsUse('hasHooks')}`,
      `export const hasIslandOptOutPlugins = ${pluginsUse('hasEnv')}`,
      `export const islandsV2Enabled = ${componentIslands && isIslandsV2(ctx.nuxt.options)}`,
      `export const islandTeleports = ${componentIslands && !isIslandsV2(ctx.nuxt.options)}`,
    ].join('\n\n')
  },
}

const TYPE_FILENAME_RE = /\.([cm])?[jt]s$/
const DECLARATION_RE = /\.d\.[cm]?ts$/
export const buildTypeTemplate: NuxtTemplate = {
  filename: 'types/build.d.ts',
  dependsOn: [],
  getContents ({ app, nuxt }) {
    let declarations = ''

    if (nuxt.options.experimental.componentIslands) {
      declarations += 'declare module "#build/island-slots";\ndeclare module "#build/island-ssr";\n'
      if (isIslandsV2(nuxt.options)) {
        declarations += 'declare module "#islands-v2-manifest";\n'
      }
    }

    for (const file of app.templates) {
      if (file.write || !file.filename || DECLARATION_RE.test(file.filename)) {
        continue
      }

      if (TYPE_FILENAME_RE.test(file.filename)) {
        const typeFilenames = new Set([file.filename.replace(TYPE_FILENAME_RE, '.d.$1ts'), file.filename.replace(TYPE_FILENAME_RE, '.d.ts')])
        if (app.templates.some(f => f.filename && typeFilenames.has(f.filename))) {
          continue
        }
      }

      // declare both extensioned (`#build/foo.mjs`) and bare (`#build/foo`) module specifiers
      const fullSpecifier = join('#build', file.filename)
      declarations += 'declare module ' + JSON.stringify(fullSpecifier) + ';\n'
      const bareSpecifier = fullSpecifier.replace(/\.m?js$/, '')
      if (bareSpecifier !== fullSpecifier) {
        declarations += 'declare module ' + JSON.stringify(bareSpecifier) + ';\n'
      }
    }

    return declarations
  },
}

const strippedAtAliases = {
  '@': '',
  '@@': '',
}

/**
 * Route-rule keys already reported as colliding once normalised, so a collision is
 * reported once per build rather than once per compilation pass.
 */
const warnedKeyCollisions = new WeakMap<Nuxt, Set<string>>()

const ROUTER_OPTIONS_FILE_RE = /(?:^|[/\\])router\.options\.\w+$/

/** Compiled matchers, keyed by a hash of the route rules they were compiled from. */
const cachedMatchers = new WeakMap<Nuxt, Record<string, string>>()

function serializeAppRouteRules (routeRules: Record<string, any>, isWildcardRedirect: (redirect: unknown) => boolean): string {
  return `{${Object.entries(routeRules)
    .filter(([name, value]) => value !== undefined && VALID_MANIFEST_KEYS.includes(name))
    .map(([name, value]) => {
      if (name === 'redirect') {
        const redirectOptions = value as { to: string, base?: string, _redirectStripBase?: string } | string
        value = typeof redirectOptions === 'string'
          ? redirectOptions
          : isWildcardRedirect(redirectOptions) ? { to: redirectOptions.to, base: redirectOptions.base ?? redirectOptions._redirectStripBase ?? '' } : redirectOptions.to
      }
      if (name === 'appMiddleware') {
        const appMiddlewareOptions = value as string | string[] | Record<string, boolean>
        if (typeof appMiddlewareOptions === 'string') {
          value = { [appMiddlewareOptions]: true }
        } else if (Array.isArray(appMiddlewareOptions)) {
          const normalizedRules: Record<string, boolean> = {}
          for (const middleware of appMiddlewareOptions) {
            normalizedRules[middleware] = true
          }
          value = normalizedRules
        }
      }
      if (name === 'cache' || name === 'isr' || name === 'swr') {
        name = 'payload'
        value = Boolean(value)
      }
      return `${name}: ${JSON.stringify(value)}`
    }).join(',')
  }}`
}

export const routeRulesTemplate: NuxtTemplate = {
  filename: 'route-rules.mjs',
  // route rules can come from page sources (`defineRouteRules`), and `router.options` files
  // can set `sensitive`
  dependsOn: (change, { nuxt }) => !!nuxt.options.experimental.inlineRouteRules || ROUTER_OPTIONS_FILE_RE.test(change.path),
  async getContents ({ nuxt }) {
    const matching = getRouteRulesMatching(nuxt)
    const allRoutes = runWithNuxtContext(nuxt, () => matching.resolveRoutes(nuxt))
    reportChangedRouteRuleKeys(nuxt, allRoutes)
    const pageRoutes = matching.resolvePageRoutes(allRoutes)
      .filter(route => route.route !== '/__nuxt_error' && !isGeneratedPayloadRouteRule(route, nuxt.options._payloadRouteRuleKeys))
    const hasClientRules = (data: Record<string, any>) => VALID_MANIFEST_KEYS.some(key => data[key] !== undefined)
    const routes = pageRoutes.filter(route => hasClientRules(route.data))
    const caseSensitiveRouteRules = !!nuxt.options.router.options.sensitive
    const caseDependent = routes
      .map(({ route }) => ({ route, part: matching.findCaseDependentRouteRuleKeyPart(route) }))
      .find((entry): entry is { route: string, part: string } => entry.part !== undefined)
    const mayBeCaseSensitive = caseSensitiveRouteRules || (!!caseDependent && !!await findRouterOptionsFileDefining(nuxt, 'sensitive'))
    if (caseDependent && !mayBeCaseSensitive) {
      throw pageDiagnostics.NUXT_B4022(caseDependent, { method: 'error' })
    }
    const hasRedirects = `export const hasRedirects = ${routes.some(({ data }) => !!data.redirect)}`
    if (!routes.length) {
      return [hasRedirects, `export default () => ({})`].join('\n')
    }
    const serialize = (rules: Record<string, any>) => serializeAppRouteRules(rules, matching.isWildcardRedirect)
    if (routes.length === 1 && routes[0]!.route === '/**' && !matching.isWildcardRedirect(routes[0]!.data.redirect)) {
      return [hasRedirects, `export default () => (${serialize(routes[0]!.data)})`].join('\n')
    }
    const cache = cachedMatchers.get(nuxt) ?? cachedMatchers.set(nuxt, {}).get(nuxt)!
    const cacheKey = hash({ routes, pageKeys: pageRoutes.map(route => route.route), mayBeCaseSensitive, nitroMajor: matching.nitroMajor })
    if (cache[cacheKey]) {
      return cache[cacheKey]
    }
    // rou3 matches keys case-sensitively, but vue-router matches routes case-insensitively
    // unless `sensitive`, so an insensitive-routing rule keyed `/Admin` would never match a
    // folded lookup and silently lose its protections. `sensitive` can also come from
    // `app/router.options.ts` (runtime-only), so emit both a decoded and a decoded+folded
    // matcher and pick at runtime.
    const warned = warnedKeyCollisions.get(nuxt) ?? warnedKeyCollisions.set(nuxt, new Set()).get(nuxt)!
    // rule keys are matched against router paths, which carry no base URL
    const clientKeys = new Set(routes.map(route => route.method ? `${route.method} ${route.route}` : route.route))
    const getNormalizedRouter = (fold: boolean) => matching.createRouter(pageRoutes, fold, (existing, route, key) => {
      // Only the matcher that will actually be used at runtime should report collisions.
      if (fold === caseSensitiveRouteRules || warned.has(key) || !(clientKeys.has(existing) || clientKeys.has(route))) { return }
      warned.add(key)
      bundlerDiagnostics.NUXT_B7022({ existing, route, canFold: fold })
    })
    const compileOptions: NonNullable<Parameters<RouteRulesRouter['compileToString']>[0]> = {
      serialize,
      filter: hasClientRules,
    }
    const sensitiveMatcher = getNormalizedRouter(false).compileToString(compileOptions)
    const foldedMatcher = getNormalizedRouter(true).compileToString(compileOptions)
    const needsRouterOptions = foldedMatcher !== sensitiveMatcher || mayBeCaseSensitive
    const wildcardRedirects = routes.some(({ data }) => matching.isWildcardRedirect(data.redirect))
    const withWildcardRedirect = (rules: string) => wildcardRedirects ? `resolveWildcardRedirect(${rules}, path)` : rules
    const mergeWith = (matcher: string, fold: boolean) => withWildcardRedirect(`mergeAllRouteRules(path => ${matcher}('', normalizePath(path, ${fold})), path, rules => defu({}, ...rules.map(r => r.data).reverse()))`)
    return cache[cacheKey] = [
      hasRedirects,
      `import { defu } from 'defu'`,
      needsRouterOptions ? `import routerOptions from '#build/router.options.mjs'` : ``,
      caseDependent ? `if (!routerOptions.sensitive) { throw new Error(${JSON.stringify(`[nuxt] The route rule \`${caseDependent.route}\` has a regex constraint that depends on letter case (\`${caseDependent.part}\`), so it cannot be matched with \`router.options.sensitive: false\`. Write the constraint for lower-case letters, such as \`[a-z]\` instead of \`[A-Z]\`.`)}) }` : ``,
      needsRouterOptions ? `const sensitiveMatcher = ${sensitiveMatcher}` : ``,
      needsRouterOptions
        ? (foldedMatcher === sensitiveMatcher ? `const foldedMatcher = sensitiveMatcher` : `const foldedMatcher = ${foldedMatcher}`)
        : `const foldedMatcher = ${foldedMatcher}`,
      matching.normalizePathCode,
      wildcardRedirects ? matching.resolveWildcardRedirectCode : ``,
      needsRouterOptions
        ? [
            `export default (path) => routerOptions.sensitive`,
            `  ? ${mergeWith('sensitiveMatcher', false)}`,
            `  : ${mergeWith('foldedMatcher', true)}`,
          ].join('\n')
        : `export default path => ${mergeWith('foldedMatcher', true)}`,
    ].filter(Boolean).join('\n')
  },
}
