import { Parser } from 'acorn'
import { describe, expect, it } from 'vitest'

import { componentsIslandsClientTemplate, componentsIslandsCompatTemplate, componentsIslandsTemplate } from '../src/components/templates.ts'
import type { Component } from '@nuxt/schema'
import type { Nuxt, NuxtApp } from 'nuxt/schema'

function makeNuxt (componentIslands: true | 'v2' = true): Nuxt {
  return {
    options: {
      rootDir: '/root',
      experimental: { componentIslands },
    },
  } as unknown as Nuxt
}

function makeComponent (overrides: Partial<Component>): Component {
  return {
    filePath: '/root/components/Some.island.vue',
    pascalName: 'Some',
    kebabName: 'some',
    chunkName: 'components/some-server',
    export: 'default',
    shortPath: 'components/Some.island.vue',
    island: true,
    mode: 'server',
    prefetch: false,
    preload: false,
    priority: 1,
    ...overrides,
  } as Component
}

describe('componentsIslandsTemplate', () => {
  it('emits parseable module output for island component names starting with a digit', async () => {
    const app = {
      components: [makeComponent({
        filePath: '/root/components/1thing.island.vue',
        pascalName: '1thing',
        kebabName: '1thing',
        chunkName: 'components/1thing-server',
        shortPath: 'components/1thing.island.vue',
      })],
      pages: [],
    } as unknown as NuxtApp

    const contents = await componentsIslandsTemplate.getContents!({ app, nuxt: makeNuxt(), options: {} })

    expect(contents).toContain('"1thing": defineAsyncComponent(')
    expect(() => Parser.parse(contents, { ecmaVersion: 'latest', sourceType: 'module' })).not.toThrow()
  })

  it('does not import vue-router when there are no server page islands', async () => {
    const app = {
      components: [makeComponent({})],
      pages: [],
    } as unknown as NuxtApp

    const contents = await componentsIslandsTemplate.getContents!({ app, nuxt: makeNuxt(), options: {} })

    expect(contents).not.toContain('vue-router')
    expect(contents).toContain('export const providePageIslandDepth')
    expect(() => Parser.parse(contents, { ecmaVersion: 'latest', sourceType: 'module' })).not.toThrow()
  })

  it('imports vue-router only when server page islands exist', async () => {
    const app = {
      components: [makeComponent({})],
      pages: [{ name: 'home', mode: 'server', file: '/root/pages/index.server.vue', path: '/' }],
    } as unknown as NuxtApp

    const contents = await componentsIslandsTemplate.getContents!({ app, nuxt: makeNuxt(), options: {} })

    expect(contents).toContain('import { viewDepthKey } from \'vue-router\'')
    expect(contents).toContain('export const providePageIslandDepth')
    expect(() => Parser.parse(contents, { ecmaVersion: 'latest', sourceType: 'module' })).not.toThrow()
  })

  it('registers nested server pages from page.children', async () => {
    const app = {
      components: [],
      pages: [{
        name: 'parent',
        file: '/root/pages/parent.vue',
        path: '/parent',
        children: [{
          name: 'parent-child',
          mode: 'server',
          file: '/root/pages/parent/child.server.vue',
          path: 'child',
        }],
      }],
    } as unknown as NuxtApp

    const contents = await componentsIslandsTemplate.getContents!({ app, nuxt: makeNuxt(), options: {} })

    expect(contents).toContain('"page_parent-child": defineAsyncComponent(')
    expect(contents).toContain('"page_parent-child": "')
    expect(contents).toContain('import { viewDepthKey } from \'vue-router\'')
    expect(() => Parser.parse(contents, { ecmaVersion: 'latest', sourceType: 'module' })).not.toThrow()
  })

  it('lists islands and server pages on the server', async () => {
    const contents = await componentsIslandsTemplate.getContents!({ app: makeServerApp(), nuxt: makeNuxt(), options: {} })

    expect(componentsIslandsTemplate.filename).toBe('components.islands.server.mjs')
    expect(contents).toContain('"Some": defineAsyncComponent(() => import(')
    expect(contents).toContain('"page_home": defineAsyncComponent(() => import(')
    expect(contents).toContain('"page_home": "')
  })
})

describe('componentsIslandsClientTemplate', () => {
  it('keeps the server entries on the client for legacy islands', async () => {
    const ctx = { app: makeServerApp(), nuxt: makeNuxt(), options: {} }

    const client = await componentsIslandsClientTemplate.getContents!(ctx)

    expect(componentsIslandsClientTemplate.filename).toBe('components.islands.client.mjs')
    expect(client).toBe(await componentsIslandsTemplate.getContents!(ctx))
    expect(client).toContain('import.meta.client ? Object.create(null)')
  })

  it('exports the same names as the server template without importing any island under v2', async () => {
    const ctx = { app: makeServerApp(), nuxt: makeNuxt('v2'), options: {} }

    const client = await componentsIslandsClientTemplate.getContents!(ctx)
    const server = await componentsIslandsTemplate.getContents!(ctx)

    expect(client).not.toContain('import(')
    expect(server).toContain('import(')
    expect(exportedNames(client)).toEqual(exportedNames(server))
  })
})

describe('componentsIslandsCompatTemplate', () => {
  it('keeps the full name resolvable through the mode-specific template', async () => {
    const contents = await componentsIslandsCompatTemplate.getContents!({ app: {} as NuxtApp, nuxt: makeNuxt(), options: {} })

    expect(componentsIslandsCompatTemplate.filename).toBe('components.islands.mjs')
    expect(contents).toContain('export * from \'#build/components.islands\'')
  })
})

function makeServerApp (): NuxtApp {
  return {
    components: [makeComponent({})],
    pages: [{ name: 'home', mode: 'server', file: '/root/pages/index.server.vue', path: '/' }],
  } as unknown as NuxtApp
}

function exportedNames (code: string) {
  return [...code.matchAll(/^export const (\w+)/gm)].map(m => m[1]).sort()
}
