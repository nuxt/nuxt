import { isAbsolute, join, relative } from 'pathe'
import { genDynamicImport, genDynamicTypeImport, genObjectKey, genString } from 'knitwork'
import { hash } from 'ohash'
import { resolveTypeImportSpecifier } from '@nuxt/kit/internal'
import type { Component, ComponentMeta, NuxtApp, NuxtPage, NuxtPluginTemplate, NuxtTemplate } from 'nuxt/schema'

type ResolvedComponentType = {
  pascalName: string
  type: string
  meta?: ComponentMeta
}

type ImportMagicCommentsOptions = {
  chunkName: string
  prefetch?: boolean | number
  preload?: boolean | number
}

const createImportMagicComments = (options: ImportMagicCommentsOptions) => {
  const { chunkName, prefetch, preload } = options
  return [
    `webpackChunkName: "${chunkName}"`,
    prefetch === true || typeof prefetch === 'number' ? `webpackPrefetch: ${prefetch}` : false,
    preload === true || typeof preload === 'number' ? `webpackPreload: ${preload}` : false,
  ].filter(Boolean).join(', ')
}

function isIslandComponent (component: Component, components: Component[]) {
  return component.island || (component.mode === 'server' && !components.some(c => c.pascalName === component.pascalName && c.mode === 'client'))
}

const emptyComponentsPlugin = `
import { defineNuxtPlugin } from '#app/nuxt'
export default defineNuxtPlugin({
  name: 'nuxt:global-components',
})
`

const emptyComponentsIslands = [
  'export const islandComponents = Object.create(null)',
  'export const pageIslandRoutes = Object.create(null)',
  'export const providePageIslandDepth = () => {}',
].join('\n')

export const componentsPluginTemplate: NuxtPluginTemplate = {
  filename: 'components.plugin.mjs',
  dependsOn: [],
  getContents ({ app }) {
    const lazyGlobalComponents = new Set<string>()
    const syncGlobalComponents = new Set<string>()
    for (const component of app.components) {
      if (component.global === 'sync') {
        syncGlobalComponents.add(component.pascalName)
      } else if (component.global) {
        lazyGlobalComponents.add(component.pascalName)
      }
    }
    if (!lazyGlobalComponents.size && !syncGlobalComponents.size) { return emptyComponentsPlugin }

    const lazyComponents = [...lazyGlobalComponents]
    const syncComponents = [...syncGlobalComponents]

    return `import { defineNuxtPlugin } from '#app/nuxt'
import { ${[...lazyComponents.map(c => 'Lazy' + c), ...syncComponents].join(', ')} } from '#components'
const lazyGlobalComponents = [
  ${lazyComponents.map(c => `["${c}", Lazy${c}]`).join(',\n')},
  ${syncComponents.map(c => `["${c}", ${c}]`).join(',\n')}
]

export default defineNuxtPlugin({
  name: 'nuxt:global-components',
  setup (nuxtApp) {
    for (const [name, component] of lazyGlobalComponents) {
      nuxtApp.vueApp.component(name, component)
      nuxtApp.vueApp.component('Lazy' + name, component)
    }
  }
})
`
  },
}

export const componentNamesTemplate: NuxtTemplate = {
  filename: 'component-names.mjs',
  dependsOn: [],
  getContents ({ app }) {
    const componentNames = new Set<string>()
    for (const c of app.components) {
      if (!c.island) {
        componentNames.add(c.pascalName)
      }
    }
    return `export const componentNames = ${JSON.stringify([...componentNames])}`
  },
}

function collectServerPages (pages?: NuxtPage[]): NuxtPage[] {
  if (!pages?.length) {
    return []
  }
  const result: NuxtPage[] = []
  for (const page of pages) {
    if (page.mode === 'server' && page.file && page.name) {
      result.push(page)
    }
    if (page.children?.length) {
      result.push(...collectServerPages(page.children))
    }
  }
  return result
}

export const componentsIslandsTemplate: NuxtTemplate = {
  filename: 'components.islands.server.mjs',
  dependsOn: [],
  getContents ({ app, nuxt }) {
    if (!nuxt.options.experimental.componentIslands) {
      return emptyComponentsIslands
    }

    const components = app.components
    const pages = app.pages
    const islands = components.filter(component => isIslandComponent(component, components))

    const serverPages = collectServerPages(pages)
    const pageExports = serverPages.map((p) => {
      return `"page_${p.name}": defineAsyncComponent(${genDynamicImport(p.file!)}.then(c => c.default || c))`
    })
    // map each `page_<name>` to a stable, opaque marker derived from the page's file path.
    const pageIslandRoutes = serverPages.map((p) => {
      return `  "page_${p.name}": ${JSON.stringify(hash(relative(nuxt.options.rootDir, p.file!)))}`
    })

    return [
      'import { defineAsyncComponent } from \'vue\'',
      'export const islandComponents = import.meta.client ? Object.create(null) : Object.assign(Object.create(null), {',
      islands.map(
        (c) => {
          const exp = c.export === 'default' ? 'c.default || c' : `c['${c.export}']`
          const comment = createImportMagicComments(c)
          return `  "${c.pascalName}": defineAsyncComponent(${genDynamicImport(c.filePath, { comment })}.then(c => ${exp}))`
        },
      ).concat(pageExports).join(',\n'),
      '})',
      'export const pageIslandRoutes = import.meta.client ? Object.create(null) : Object.assign(Object.create(null), {',
      pageIslandRoutes.join(',\n'),
      '})',
      // Only pull `vue-router` (and its devtools chain) into the server bundle
      // when the app actually has server page islands to render.
      serverPages.length
        ? [
            'import { computed, provide } from \'vue\'',
            'import { viewDepthKey } from \'vue-router\'',
            'export const providePageIslandDepth = import.meta.client ? () => {} : (route, expectedIslandKey) => {',
            '  provide(viewDepthKey, computed(() => {',
            '    const depth = route.matched.findIndex(m => m.components?.default?.__nuxt_island === expectedIslandKey)',
            '    return depth === -1 ? 0 : depth + 1',
            '  }))',
            '}',
          ].join('\n')
        : 'export const providePageIslandDepth = () => {}',
    ].join('\n')
  },
}

export const componentsIslandsClientTemplate: NuxtTemplate = {
  filename: 'components.islands.client.mjs',
  dependsOn: [],
  getContents: () => emptyComponentsIslands,
}

export const componentsIslandsCompatTemplate: NuxtTemplate = {
  filename: 'components.islands.mjs',
  dependsOn: [],
  getContents: () => 'export * from \'#build/components.islands\'\n',
}

const NON_VUE_RE = /\b\.(?!vue)\w+$/g

function escapeJsDocText (value: string) {
  return value.replace(/\*\//g, '* /')
}

function renderComponentJsDoc (meta?: ComponentMeta, options: { indent?: string, lazyName?: string } = {}) {
  if (!meta?.description && !meta?.docsUrl) {
    return ''
  }
  const indent = options.indent || ''
  const sections: string[] = []
  if (options.lazyName) {
    sections.push(`Lazy-loaded version of \`<${options.lazyName}>\`.`)
  }
  if (meta?.description) {
    sections.push(escapeJsDocText(meta.description))
  }
  if (meta?.docsUrl) {
    sections.push(`@see ${escapeJsDocText(meta.docsUrl)}`)
  }
  return `${indent}/**\n${indent} * ${sections.join(`\n${indent} *\n${indent} * `)}\n${indent} */\n`
}

function resolveComponentTypes (app: NuxtApp, baseDir: string, dynamic: boolean, extensions: string[]) {
  const componentTypes: ResolvedComponentType[] = []
  for (const c of app.components) {
    if (c.island) {
      continue
    }
    // Use declarationPath if provided, otherwise fall back to filePath
    const filePath = c.declarationPath || c.filePath
    let type = dynamic ? renderDynamicTypeImport(baseDir, filePath, c.export, extensions) : renderLegacyTypeImport(baseDir, filePath, c.export, extensions)

    if (c.mode === 'server') {
      if (app.components.some(other => other.pascalName === c.pascalName && other.mode === 'client')) {
        continue
      }
      type = `IslandComponent<${type}>`
    }
    componentTypes.push({ pascalName: c.pascalName, type, meta: c.meta })
  }

  return componentTypes
}

function toTypeImportPath (baseDir: string, filePath: string, extensions: string[]) {
  if (!isAbsolute(filePath)) {
    return filePath.replace(NON_VUE_RE, '')
  }
  return resolveTypeImportSpecifier(filePath, baseDir, { extensions })
}

function renderDynamicTypeImport (baseDir: string, filePath: string, exportName: string, extensions: string[]) {
  return genDynamicTypeImport(toTypeImportPath(baseDir, filePath, extensions), exportName)
}

// TODO: remove when https://youtrack.jetbrains.com/issue/WEB-76306/ is fixed
function renderLegacyTypeImport (baseDir: string, filePath: string, exportName: string, extensions: string[]) {
  return `typeof ${genDynamicImport(toTypeImportPath(baseDir, filePath, extensions), { wrapper: false })}['${exportName}']`
}

// island props are sent through `JSON.stringify`, so values it drops or rewrites are rejected
const islandType = `
type IslandSerialized<T> = T extends string | number | boolean | null | undefined
  ? T
  : T extends ((...args: any[]) => any) | Date | Map<any, any> | Set<any> | RegExp | bigint | symbol
    ? never
    : T extends object
      ? { [K in keyof T]: IslandSerialized<T[K]> }
      : T
type IslandProps<T> = T extends new (...args: any) => { $props: infer P }
  ? new () => { $props: { [K in keyof P]: K extends \`on\${Capitalize<string>}\` | keyof VNodeProps ? P[K] : P[K] & IslandSerialized<P[K]> } }
  : unknown
export type IslandComponent<T> = DefineComponent<{}, {refresh: () => Promise<void>}, {}, {}, {}, {}, {}, {}, string, {}, {}, {}, SlotsType<{ fallback: { error: unknown } }>> & T & IslandProps<T>
`
const hydrationTypes = `
export type HydrationStrategies = {
  hydrateOnVisible?: IntersectionObserverInit | true
  hydrateOnIdle?: number | true
  hydrateOnInteraction?: keyof HTMLElementEventMap | Array<keyof HTMLElementEventMap> | true
  hydrateOnMediaQuery?: string
  hydrateAfter?: number
  hydrateWhen?: boolean
  hydrateNever?: true
}
export type LazyComponent<T> = DefineComponent<HydrationStrategies, {}, {}, {}, {}, {}, {}, { hydrated: () => void }> & T
`
const lazyHelperTypes = `
type _LazyHydrationProps = HydrationStrategies & { onHydrated?: () => void }
type _LazyEmit = (event: 'hydrated') => void
type _LazyContext<R> = [0] extends [1 & R]
  ? R
  : '__ctx' extends keyof R
    ? R extends { __ctx?: infer Ctx }
      ? Omit<R, '__ctx'> & {
          __ctx?: Ctx extends { props?: infer P, emit?: infer E }
            ? Omit<Ctx, 'props' | 'emit'> & {
                props: P & _LazyHydrationProps
                emit: E & _LazyEmit
              }
            : Ctx
        }
      : R
    : R

declare function _lazy<P, A extends unknown[], R extends { __ctx?: unknown }>(component: (props: P, ...args: A) => R): (props: P & _LazyHydrationProps, ...args: A) => _LazyContext<R>
declare function _lazy<T>(component: T): LazyComponent<T>
`
/** Component types with paths relative to `buildDir`, which only a declaration file keeps out of type checks and the build cache key. */
export const componentsRawTypesTemplate = {
  filename: 'types/component-types.d.ts' as const,
  dependsOn: [],
  write: true,
  getContents: ({ app, nuxt }) => {
    const componentTypes = resolveComponentTypes(app, join(nuxt.options.buildDir, 'types'), nuxt.options.experimental.typescriptPlugin, nuxt.options.extensions)
    const hasIslandTypes = componentTypes.some(({ type }) => type.startsWith('IslandComponent<'))
    return `
${hasIslandTypes ? `import type { DefineComponent, SlotsType, VNodeProps } from 'vue'\n${islandType}` : ''}
${componentTypes.map(({ pascalName, type, meta }) => `${renderComponentJsDoc(meta)}export declare const ${pascalName}: ${type}`).join('\n')}
export {}
`
  },
} satisfies NuxtTemplate

// TypeScript preserves generic SFC type parameters only across function calls (requiring a .ts module);
// per-component helpers prevent unrelated components from forming inference cycles.
export const componentsDeclarationTemplate = {
  filename: 'components.ts' as const,
  dependsOn: [],
  write: true,
  getContents: ({ app, nuxt }) => {
    const componentTypes = resolveComponentTypes(app, nuxt.options.buildDir, nuxt.options.experimental.typescriptPlugin, nuxt.options.extensions)
    const rawTypes = genString(`./${componentsRawTypesTemplate.filename.replace(/\.d\.ts$/, '')}`)
    return `
import type { DefineComponent } from 'vue'
import type * as _components from ${rawTypes}
export * from ${rawTypes}
${hydrationTypes}
${lazyHelperTypes}
${componentTypes.map(({ pascalName }) => `function _lazy_${pascalName} (component: typeof _components.${pascalName}) { return _lazy(component) }`).join('\n')}
${componentTypes.map(({ pascalName, meta }) => `${renderComponentJsDoc(meta, { lazyName: pascalName })}export declare const Lazy${pascalName}: ReturnType<typeof _lazy_${pascalName}>`).join('\n')}

export declare const componentNames: string[]
`
  },
} satisfies NuxtTemplate

export const componentsTypeTemplate = {
  filename: 'types/components.d.ts' as const,
  dependsOn: [],
  getContents: ({ app, nuxt }) => {
    const componentTypes = resolveComponentTypes(app, join(nuxt.options.buildDir, 'types'), nuxt.options.experimental.typescriptPlugin, nuxt.options.extensions)
    const hasIslandTypes = Boolean(nuxt.options.experimental.componentIslands) || componentTypes.some(({ type }) => type.startsWith('IslandComponent<'))
    const globalComponentNames = new Set<string>()
    const islandComponentNames = new Set<string>()
    for (const component of app.components) {
      if (component.global) {
        globalComponentNames.add(component.pascalName)
        globalComponentNames.add(`Lazy${component.pascalName}`)
      }
      if (nuxt.options.experimental.componentIslands && isIslandComponent(component, app.components)) {
        islandComponentNames.add(component.pascalName)
      }
    }
    const literals = [
      globalComponentNames.size ? `    componentName: ${[...globalComponentNames].map(name => genString(name)).join(' | ')} | (string & {})` : '',
      islandComponentNames.size ? `    islandName: ${[...islandComponentNames].map(name => genString(name)).join(' | ')}` : '',
    ].filter(Boolean)
    return `
${hasIslandTypes ? `import type { DefineComponent, SlotsType, VNodeProps } from 'vue'\n${islandType}` : ''}
interface _GlobalComponents {
${componentTypes.map(({ pascalName, type, meta }) => `${renderComponentJsDoc(meta, { indent: '  ' })}  ${genObjectKey(pascalName)}: ${type}`).join('\n')}
${componentTypes.map(({ pascalName, meta }) => `${renderComponentJsDoc(meta, { indent: '  ', lazyName: pascalName })}  ${genObjectKey(`Lazy${pascalName}`)}: typeof import('../components').Lazy${pascalName}`).join('\n')}
}

declare module 'vue' {
  export interface GlobalComponents extends _GlobalComponents { }
}
${literals.length
      ? `
declare module '#app' {
  interface NuxtAppLiterals {
${literals.join('\n')}
  }
}
`
      : ''}
export {}
`
  },
} satisfies NuxtTemplate

export const componentsMetadataTemplate: NuxtTemplate = {
  filename: 'components.json',
  dependsOn: [],
  write: true,
  getContents: ({ app }) => JSON.stringify(app.components, null, 2),
}
