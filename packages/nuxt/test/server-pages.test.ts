import { fileURLToPath } from 'node:url'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { join } from 'pathe'
import { pageDiagnostics } from '@nuxt/kit/internal'
import { createApp } from '../src/core/app.ts'
import { loadNuxt } from '../src/index.ts'

const fixtureDir = fileURLToPath(new URL('./pages-fixture', import.meta.url))

afterEach(() => {
  vi.restoreAllMocks()
})

describe('nested server pages module hooks', () => {
  it('warns with NUXT_B4008 when a nested server page is used with `ssr: false`', async () => {
    const warn = vi.spyOn(pageDiagnostics, 'NUXT_B4008').mockReturnValue(undefined as never)
    const nuxt = await loadNuxt({
      cwd: fixtureDir,
      overrides: {
        dev: false,
        ssr: false,
        experimental: { componentIslands: 'auto' },
      },
    })
    try {
      const app = nuxt.apps.default = createApp(nuxt)
      app.pages = [{
        name: 'parent',
        path: '/parent',
        file: join(nuxt.options.srcDir, 'pages/parent.vue'),
        children: [{
          name: 'parent-child',
          path: 'child',
          mode: 'server',
          file: join(nuxt.options.srcDir, 'pages/parent/child.server.vue'),
        }],
      }]
      await nuxt.callHook('app:templates', app)
      expect(warn).toHaveBeenCalledTimes(1)
    } finally {
      await nuxt.close()
    }
  })

  it('removes nested server pages from the manifest while keeping ordinary child pages', async () => {
    const nuxt = await loadNuxt({
      cwd: fixtureDir,
      overrides: { dev: false },
    })
    try {
      const app = nuxt.apps.default = createApp(nuxt)
      app.pages = [{
        name: 'parent',
        path: '/parent',
        file: join(nuxt.options.srcDir, 'pages/parent.vue'),
        children: [
          {
            name: 'parent-server',
            path: 'server',
            mode: 'server',
            file: join(nuxt.options.srcDir, 'pages/parent/server.server.vue'),
          },
          {
            name: 'parent-plain',
            path: 'plain',
            file: join(nuxt.options.srcDir, 'pages/parent/plain.vue'),
          },
        ],
      }]
      const manifest: Record<string, any> = {
        server: { src: 'pages/parent/server.server.vue', file: 'server.js' },
        plain: { src: 'pages/parent/plain.vue', file: 'plain.js' },
        parent: { src: 'pages/parent.vue', file: 'parent.js' },
      }
      await nuxt.callHook('build:manifest', manifest)
      expect(manifest).toEqual({
        plain: { src: 'pages/parent/plain.vue', file: 'plain.js' },
        parent: { src: 'pages/parent.vue', file: 'parent.js' },
      })
    } finally {
      await nuxt.close()
    }
  })
})

describe('prerendered pages', () => {
  it.each([['always', ['/', '/about/', '/api/data']], ['never', ['/', '/about', '/api/data']]] as const)('prerenders the paths that pages match with trailingSlash: %s', async (trailingSlash, expected) => {
    const nuxt = await loadNuxt({ cwd: fixtureDir, overrides: { dev: false, router: { options: { trailingSlash } } } })
    try {
      const file = join(nuxt.options.srcDir, 'pages/index.vue')
      await nuxt.callHook('pages:resolved', [{ path: '/', file }, { path: '/about', file }])
      // Nitro adds the paths of the route rules with `prerender: true`
      const routes = new Set(['/', '/about', '/api/data'])
      await nuxt.callHook('prerender:routes', { routes })
      expect([...routes].sort()).toEqual(expected)
    } finally {
      await nuxt.close()
    }
  })
})
