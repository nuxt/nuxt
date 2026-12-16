import { afterEach, describe, expect, it, vi } from 'vitest'
import { resolve } from 'pathe'
import type { Nuxt, NuxtConfig } from '@nuxt/schema'

import { resolveNuxtOptions } from '../../nuxt/src/config/index.ts'
import { resolveViteOptions } from '../src/utils/options.ts'

const existingPaths = new Set<string>()

vi.mock('node:fs', async importOriginal => ({
  ...await importOriginal<typeof import('node:fs')>(),
  existsSync: (id: string) => existingPaths.has(id) || id.endsWith('app'),
}))

function resolveVite (config: NuxtConfig, setup?: (options: Nuxt['options']) => void) {
  const options = resolveNuxtOptions({ rootDir: '/project', workspaceDir: '/project', test: false, ...config })
  setup?.(options)
  return resolveViteOptions({ options } as Nuxt)
}

describe('resolveViteOptions', () => {
  afterEach(() => {
    existingPaths.clear()
  })

  it('derives the defaults from the Nuxt options', () => {
    const options = resolveNuxtOptions({ rootDir: '/project', workspaceDir: '/project', test: false })
    const vite = resolveViteOptions({ options } as Nuxt)

    expect(vite.root).toBe('/project/app')
    expect(vite.mode).toBe('production')
    expect(vite.define).toEqual({
      '__VUE_OPTIONS_API__': false,
      '__VUE_PROD_DEVTOOLS__': false,
      '__VUE_PROD_HYDRATION_MISMATCH_DETAILS__': false,
      'process.dev': false,
      'import.meta.dev': false,
      'process.test': false,
      'import.meta.test': false,
    })
    expect(vite.resolve.extensions).toEqual(['.mjs', '.js', '.cjs', '.mts', '.ts', '.cts', '.tsx', '.jsx', '.vue', '.json'])
    expect(vite).toHaveProperty('publicDir', false)
    expect(vite.clearScreen).toBe(true)
    expect(vite.build).toEqual({ assetsDir: '_nuxt/', emptyOutDir: false })
    expect(vite.server.fs?.allow).toEqual(['/project/.nuxt', '/project/app', '/project'])
    expect(vite.cacheDir).toBe('/project/node_modules/.cache/vite')
    expect(vite.optimizeDeps).toEqual({ include: [], exclude: ['vue-demi'] })
    expect(vite.vueJsx).toEqual({ isCustomElement: undefined, defineComponentName: ['defineComponent', 'defineNuxtComponent'] })
    expect(vite.vue.isProduction).toBe(true)
    expect(vite.vue.template?.compilerOptions).toBe(options.vue.compilerOptions)
    expect(vite.vue.template?.transformAssetUrls).toBe(options.vue.transformAssetUrls)
    expect(vite.vue.script?.hoistStatic).toBeUndefined()
    expect(vite.vue.features?.propsDestructure).toBe(true)
  })

  it('derives development defaults', () => {
    const vite = resolveVite({ dev: true, debug: { hydration: true }, vue: { optionsApi: true } })
    expect(vite.mode).toBe('development')
    expect(vite.vue.isProduction).toBe(false)
    expect(vite.define).toMatchObject({
      '__VUE_OPTIONS_API__': true,
      '__VUE_PROD_HYDRATION_MISMATCH_DETAILS__': true,
      'process.dev': true,
      'import.meta.dev': true,
    })
  })

  it('reads Nuxt options changed after config load', () => {
    const vite = resolveVite({}, (options) => {
      options.app.buildAssetsDir = '/assets/'
      options.vue.compilerOptions.comments = true
    })
    expect(vite.build.assetsDir).toBe('assets/')
    expect(vite.vue.template?.compilerOptions).toEqual({ comments: true })
  })

  it('prefers values set in `vite`', () => {
    const isCustomElement = (tag: string) => tag.startsWith('x-')
    const vite = resolveVite({
      vue: { propsDestructure: false, compilerOptions: { isCustomElement } },
      vite: {
        root: '/custom-root',
        mode: 'staging',
        define: { 'import.meta.test': 'user', '__USER__': '1' },
        resolve: { extensions: ['.js'] },
        clearScreen: false,
        build: { assetsDir: 'static', emptyOutDir: true },
        server: { fs: { allow: ['/allowed', '/project'] } },
        cacheDir: '/cache',
        vue: { isProduction: false, script: { hoistStatic: false }, features: { propsDestructure: true } },
        vueJsx: { isCustomElement: () => false, defineComponentName: ['defineThing'] },
      },
    })
    expect(vite.root).toBe('/custom-root')
    expect(vite.mode).toBe('staging')
    expect(vite.define).toMatchObject({ 'import.meta.test': 'user', '__USER__': '1', 'process.test': false })
    expect(vite.resolve.extensions).toEqual(['.js'])
    expect(vite.clearScreen).toBe(false)
    expect(vite.build).toEqual({ assetsDir: 'static', emptyOutDir: true })
    expect(vite.server.fs?.allow).toEqual(['/project/.nuxt', '/project/app', '/project', '/allowed'])
    expect(vite.cacheDir).toBe('/cache')
    expect(vite.vue.isProduction).toBe(false)
    expect(vite.vue.script?.hoistStatic).toBe(false)
    expect(vite.vue.features?.propsDestructure).toBe(true)
    expect(vite.vueJsx?.isCustomElement).not.toBe(isCustomElement)
    expect(vite.vueJsx?.defineComponentName).toEqual(['defineThing', 'defineNuxtComponent'])
  })

  it('merges values modules write into `vite` on top of the defaults', () => {
    const nodeTransform = () => {}
    const vite = resolveVite({ vue: { compilerOptions: { comments: true } } }, (options) => {
      options.vite.optimizeDeps.include.push('included')
      options.vite.optimizeDeps.exclude.push('excluded')
      options.vite.define.__MODULE__ = '1'
      const template = options.vite.vue.template
      template.compilerOptions = { ...template.compilerOptions, nodeTransforms: [nodeTransform] }
      template.transformAssetUrls = { ...template.transformAssetUrls as object, BImg: ['src'] }
    })
    expect(vite.optimizeDeps).toEqual({ include: ['included'], exclude: ['excluded', 'vue-demi'] })
    expect(vite.define).toMatchObject({ '__MODULE__': '1', 'process.dev': false })
    expect(vite.vue.template?.compilerOptions).toEqual({ comments: true, nodeTransforms: [nodeTransform] })
    expect(vite.vue.template?.transformAssetUrls).toEqual({
      video: ['src', 'poster'],
      source: ['src'],
      img: ['src'],
      image: ['xlink:href', 'href'],
      use: ['xlink:href', 'href'],
      BImg: ['src'],
    })
  })

  it('keeps the node transforms in `vue.compilerOptions` before those added to `vite`', () => {
    const first = () => {}
    const second = () => {}
    const vite = resolveVite({
      vue: { compilerOptions: { nodeTransforms: [first] } },
      vite: { vue: { template: { compilerOptions: { nodeTransforms: [second] } } } },
    })
    expect(vite.vue.template?.compilerOptions?.nodeTransforms).toEqual([first, second])
  })

  it('passes the node transforms added to `vue.compilerOptions` after config load to the template compiler', () => {
    const userTransform = () => {}
    const addedTransform = () => {}
    const viteTransform = () => {}
    const addTransform = (options: Nuxt['options']) => {
      const compilerOptions = options.vue.compilerOptions
      options.vue.compilerOptions = { ...compilerOptions, nodeTransforms: [...compilerOptions.nodeTransforms || [], addedTransform] }
    }
    const vue = { compilerOptions: { nodeTransforms: [userTransform] } }

    expect(resolveVite({ vue }, addTransform).vue.template?.compilerOptions).toEqual({ nodeTransforms: [userTransform, addedTransform] })
    expect(resolveVite({ vue, vite: { vue: { template: { compilerOptions: { comments: true, nodeTransforms: [viteTransform] } } } } }, addTransform).vue.template?.compilerOptions)
      .toEqual({ comments: true, nodeTransforms: [userTransform, addedTransform, viteTransform] })
    expect(resolveVite({ vue }, (options) => {
      addTransform(options)
      options.vite.vue.template.compilerOptions = { comments: true }
    }).vue.template?.compilerOptions).toEqual({ comments: true, nodeTransforms: [userTransform, addedTransform] })
  })

  it('merges the tags of `vite.vue.template.transformAssetUrls` given as `{ base, includeAbsolute, tags }`', () => {
    const vite = resolveVite({ vite: { vue: { template: { transformAssetUrls: { includeAbsolute: true, tags: { BImg: ['src'] } } } } } })
    expect(vite.vue.template?.transformAssetUrls).toEqual({
      includeAbsolute: true,
      tags: {
        video: ['src', 'poster'],
        source: ['src'],
        img: ['src'],
        image: ['xlink:href', 'href'],
        use: ['xlink:href', 'href'],
        BImg: ['src'],
      },
    })
  })

  it('uses a `vite.vue.template.transformAssetUrls` that is not an object as it is', () => {
    expect(resolveVite({ vite: { vue: { template: { transformAssetUrls: false } } } }).vue.template?.transformAssetUrls).toBe(false)
  })

  it.each<[string, NuxtConfig, string]>([
    ['under workspaceDir when rootDir matches workspaceDir', { rootDir: '/project', workspaceDir: '/project' }, resolve('/project', 'node_modules/.cache/vite')],
    ['under workspaceDir when nested rootDir has no node_modules', { rootDir: '/project/src', workspaceDir: '/project' }, resolve('/project', 'node_modules/.cache/vite/src')],
    ['per app in a workspace', { rootDir: '/project/apps/foo', workspaceDir: '/project' }, resolve('/project', 'node_modules/.cache/vite/apps/foo')],
    ['per app in a workspace, without collisions', { rootDir: '/project/apps_foo', workspaceDir: '/project' }, resolve('/project', 'node_modules/.cache/vite/apps_foo')],
    ['under rootDir when workspaceDir is not an ancestor', { rootDir: '/project/src', workspaceDir: '/project/src/nested' }, resolve('/project/src', 'node_modules/.cache/vite')],
  ])('resolves `cacheDir` %s', (_, config, expected) => {
    expect(resolveVite(config).cacheDir).toBe(expected)
  })

  it('resolves `cacheDir` under rootDir when it has its own node_modules', () => {
    existingPaths.add(resolve('/project/apps/foo', 'node_modules'))
    expect(resolveVite({ rootDir: '/project/apps/foo', workspaceDir: '/project' }).cacheDir).toBe(resolve('/project/apps/foo', 'node_modules/.cache/vite'))
  })
})
