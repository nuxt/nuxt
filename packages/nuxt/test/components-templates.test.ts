import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, relative } from 'pathe'
import { describe, expect, it, onTestFinished } from 'vitest'

import { componentsDeclarationTemplate, componentsRawTypesTemplate, componentsTypeTemplate } from '../src/components/templates.ts'
import { BUILTIN_COMPONENT_META, getBuiltinComponentMeta } from '../src/components/builtin-metadata.ts'
import type { Component, ComponentMeta } from '@nuxt/schema'
import type { Nuxt, NuxtApp } from 'nuxt/schema'

function makeNuxt (experimental: Partial<Nuxt['options']['experimental']> = {}): Nuxt {
  return {
    options: {
      rootDir: '/root',
      buildDir: '/root/.nuxt',
      extensions: ['.js', '.mjs', '.ts', '.tsx', '.vue', '.md'],
      experimental: { typescriptPlugin: false, componentIslands: false, ...experimental },
    },
  } as unknown as Nuxt
}

function makeComponent (overrides: Partial<Component> & Pick<Component, 'pascalName' | 'filePath'>): Component {
  return {
    kebabName: overrides.pascalName.replace(/([a-z0-9])([A-Z])/g, '$1-$2').toLowerCase(),
    chunkName: `components/${overrides.pascalName}`,
    export: 'default',
    shortPath: overrides.filePath,
    prefetch: false,
    preload: false,
    mode: 'all',
    priority: 10,
    meta: {},
    ...overrides,
  }
}

async function renderTemplates (components: Component[], experimental?: Partial<Nuxt['options']['experimental']>) {
  const app = { components, pages: [] } as unknown as NuxtApp
  const nuxt = makeNuxt(experimental)
  const declaration = await componentsDeclarationTemplate.getContents!({ app, nuxt, options: {} })
  const types = await componentsTypeTemplate.getContents!({ app, nuxt, options: {} })
  const rawTypes = await componentsRawTypesTemplate.getContents!({ app, nuxt, options: {} })
  return { declaration, rawTypes, types }
}

describe('component type templates', () => {
  it('emits JSDoc from component meta for declaration and GlobalComponents entries', async () => {
    const docsUrl = 'https://nuxt.com/docs/5.x/api/components/nuxt-layout'
    const { declaration, rawTypes, types } = await renderTemplates([
      makeComponent({
        pascalName: 'NuxtLayout',
        filePath: '/root/app/components/nuxt-layout',
        meta: {
          description: 'Renders the selected layout around pages or error content.',
          docsUrl,
        },
      }),
      makeComponent({
        pascalName: 'PlainThing',
        filePath: '/root/components/PlainThing.vue',
      }),
    ])

    const layoutJsDoc = [
      '/**',
      ' * Renders the selected layout around pages or error content.',
      ' *',
      ` * @see ${docsUrl}`,
      ' */',
    ].join('\n')
    const lazyLayoutJsDoc = [
      '/**',
      ' * Lazy-loaded version of `<NuxtLayout>`.',
      ' *',
      ' * Renders the selected layout around pages or error content.',
      ' *',
      ` * @see ${docsUrl}`,
      ' */',
    ].join('\n')
    const indentJsDoc = (jsDoc: string) => jsDoc.split('\n').map(line => `  ${line}`).join('\n')

    expect(rawTypes).toContain(`${layoutJsDoc}\nexport declare const NuxtLayout:`)
    expect(declaration).toContain(`${lazyLayoutJsDoc}\nexport declare const LazyNuxtLayout:`)
    expect(types).toContain(`${indentJsDoc(layoutJsDoc)}\n  NuxtLayout:`)
    expect(types).toContain(`${indentJsDoc(lazyLayoutJsDoc)}\n  LazyNuxtLayout:`)

    expect(rawTypes).toMatch(/export declare const PlainThing:/)
    expect(rawTypes).not.toMatch(/\/\*\*[\s\S]*\*\/\nexport declare const PlainThing:/)
    expect(declaration).not.toMatch(/\/\*\*[\s\S]*\*\/\nexport declare const LazyPlainThing:/)
    expect(types).not.toMatch(/\/\*\*[\s\S]*\*\/\n {2}PlainThing:/)
    expect(types).not.toMatch(/\/\*\*[\s\S]*\*\/\n {2}LazyPlainThing:/)
  })

  it('escapes comment terminators in component meta', async () => {
    const { declaration, types } = await renderTemplates([
      makeComponent({
        pascalName: 'UnsafeDocs',
        filePath: '/root/components/UnsafeDocs.vue',
        meta: {
          description: 'Ends early */ still documented',
          docsUrl: 'https://example.com/*/docs',
        },
      }),
    ])

    expect(declaration).toContain('Ends early * / still documented')
    expect(declaration).toContain('@see https://example.com/* /docs')
    expect(declaration).not.toContain('Ends early */ still documented')
    expect(types).toContain('Ends early * / still documented')
    expect(types).not.toMatch(/\*\/\nexport declare const UnsafeDocs:/)
  })

  it('declares a component with client and server variants once', async () => {
    const { declaration, rawTypes, types } = await renderTemplates([
      makeComponent({ pascalName: 'Paired', filePath: '/root/components/Paired.client.vue', mode: 'client' }),
      makeComponent({ pascalName: 'Paired', filePath: '/root/components/Paired.server.vue', mode: 'server' }),
    ])

    expect(rawTypes.match(/export declare const Paired:/g)).toHaveLength(1)
    expect(declaration.match(/function _lazy_Paired\b/g)).toHaveLength(1)
    expect(declaration.match(/export declare const LazyPaired:/g)).toHaveLength(1)
    expect(rawTypes).toContain('components/Paired.client.vue')
    expect(rawTypes).not.toContain('components/Paired.server.vue')
    expect(types.match(/^ {2}Paired:/gm)).toHaveLength(1)
    expect(types.match(/^ {2}LazyPaired:/gm)).toHaveLength(1)
  })

  it('names the declaration sibling of an extensionless component published as `.mjs`', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'nuxt-component-types-'))
    onTestFinished(() => rmSync(dir, { recursive: true, force: true }))
    writeFileSync(join(dir, 'foo.mjs'), 'export default {}\n')
    writeFileSync(join(dir, 'foo.d.mts'), 'declare const component: unknown\nexport default component\n')

    const { rawTypes, types } = await renderTemplates([makeComponent({ pascalName: 'Foo', filePath: join(dir, 'foo') })])

    expect(rawTypes).toContain(relative('/root/.nuxt/types', join(dir, 'foo.mjs')))
    expect(types).toContain(relative('/root/.nuxt/types', join(dir, 'foo.mjs')))
  })

  it('names the declaration sibling of a component with a custom extension', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'nuxt-component-types-'))
    onTestFinished(() => rmSync(dir, { recursive: true, force: true }))
    writeFileSync(join(dir, 'foo.md'), '# foo\n')
    writeFileSync(join(dir, 'foo.d.ts'), 'declare const component: unknown\nexport default component\n')

    const { rawTypes, types } = await renderTemplates([makeComponent({ pascalName: 'Foo', filePath: join(dir, 'foo.md') })])

    expect(rawTypes).toContain(relative('/root/.nuxt/types', join(dir, 'foo')))
    expect(types).toContain(relative('/root/.nuxt/types', join(dir, 'foo')))
    expect(rawTypes).not.toContain('foo.md')
    expect(types).not.toContain('foo.md')
  })

  it('keeps paths out of the type-checked `components.ts`', async () => {
    const { declaration, rawTypes } = await renderTemplates([
      makeComponent({ pascalName: 'CompA', filePath: '/root/components/CompA.vue' }),
    ])

    expect(rawTypes).toContain('../../components/CompA.vue')
    expect(declaration).not.toContain('CompA.vue')
  })

  it('infers lazy components independently and exports hydration helper types', async () => {
    const { declaration, rawTypes, types } = await renderTemplates([
      makeComponent({ pascalName: 'CompA', filePath: '/root/components/CompA.vue' }),
      makeComponent({ pascalName: 'CompB', filePath: '/root/components/CompB.vue' }),
      makeComponent({ pascalName: 'OnlyIsland', filePath: '/root/components/islands/OnlyIsland.vue', island: true }),
    ])

    expect(declaration).toContain('export type HydrationStrategies =')
    expect(declaration).toContain('export type LazyComponent<T> =')
    expect(declaration).toContain('function _lazy_CompA (component: typeof _components.CompA) { return _lazy(component) }')
    expect(declaration).toContain('function _lazy_CompB (component: typeof _components.CompB) { return _lazy(component) }')
    expect(declaration).toContain('export declare const LazyCompA: ReturnType<typeof _lazy_CompA>')
    expect(declaration).toContain('export declare const LazyCompB: ReturnType<typeof _lazy_CompB>')
    expect(declaration).not.toContain('OnlyIsland')
    expect(rawTypes).not.toContain('OnlyIsland')
    expect(types).not.toContain(`from 'vue'`)
    expect(types).toContain(`LazyCompA: typeof import('../components').LazyCompA`)
  })

  it.each([false, true])('conditionally imports island helper types with componentIslands=%s', async (componentIslands) => {
    const { rawTypes, types } = await renderTemplates([
      makeComponent({ pascalName: 'Regular', filePath: '/root/components/Regular.vue' }),
      ...(componentIslands ? [makeComponent({ pascalName: 'ServerOnly', filePath: '/root/components/ServerOnly.server.vue', mode: 'server' })] : []),
    ], { componentIslands })

    if (componentIslands) {
      expect(rawTypes).toContain(`import type { DefineComponent, SlotsType, VNodeProps } from 'vue'`)
      expect(rawTypes).toContain('export type IslandComponent<T> =')
      expect(types).toContain(`import type { DefineComponent, SlotsType, VNodeProps } from 'vue'`)
      expect(types).toContain('ServerOnly: IslandComponent<')
    } else {
      expect(rawTypes).not.toContain(`from 'vue'`)
      expect(rawTypes).not.toContain('IslandComponent')
      expect(types).not.toContain(`from 'vue'`)
    }
  })

  it('emits IslandComponent helpers when a server-only component exists with componentIslands disabled', async () => {
    const { rawTypes, types } = await renderTemplates([
      makeComponent({ pascalName: 'ServerOnly', filePath: '/root/components/ServerOnly.server.vue', mode: 'server' }),
    ], { componentIslands: false })

    expect(rawTypes).toContain(`import type { DefineComponent, SlotsType, VNodeProps } from 'vue'`)
    expect(rawTypes).toContain('export type IslandComponent<T> =')
    expect(rawTypes).toContain('export declare const ServerOnly: IslandComponent<')
    expect(types).toContain(`import type { DefineComponent, SlotsType, VNodeProps } from 'vue'`)
    expect(types).toContain('export type IslandComponent<T> =')
  })

  it('keeps the componentName literal union open to arbitrary strings', async () => {
    const { types } = await renderTemplates([
      makeComponent({
        pascalName: 'GlobalThing',
        filePath: '/root/components/global/GlobalThing.vue',
        global: true,
      }),
    ])

    expect(types).toContain('componentName: "GlobalThing" | "LazyGlobalThing" | (string & {})')
  })
})

describe('builtin component metadata', () => {
  const expectedNames = [
    'ClientOnly',
    'DevOnly',
    'NuxtClientFallback',
    'NuxtPage',
    'NuxtLayout',
    'NuxtLink',
    'NuxtLoadingIndicator',
    'NuxtErrorBoundary',
    'NuxtWelcome',
    'NuxtIsland',
    'NuxtImg',
    'NuxtPicture',
    'NuxtRouteAnnouncer',
    'NuxtTime',
    'NuxtAnnouncer',
  ] as const

  it('covers exactly the public built-in components with unique docs URLs', () => {
    expect(Object.keys(BUILTIN_COMPONENT_META).sort()).toEqual([...expectedNames].sort())

    const docsUrls = Object.values(BUILTIN_COMPONENT_META).map(meta => meta.docsUrl)
    expect(new Set(docsUrls).size).toBe(docsUrls.length)

    for (const name of expectedNames) {
      const meta = getBuiltinComponentMeta(name)
      expect(meta.description?.trim().length).toBeGreaterThan(0)
      expect(meta.description).toMatch(/[.!?]$/)
      expect(meta.description).not.toMatch(/^Nuxt provides\b/)
      expect(meta.docsUrl).toMatch(/^https:\/\/nuxt\.com\/docs\/5\.x\/api\/components\//)
    }
  })

  it('returns typed hover metadata for NuxtLayout', () => {
    const meta: ComponentMeta = getBuiltinComponentMeta('NuxtLayout')
    expect(meta).toEqual({
      description: 'Renders the selected layout around pages or error content.',
      docsUrl: 'https://nuxt.com/docs/5.x/api/components/nuxt-layout',
    })
  })
})
