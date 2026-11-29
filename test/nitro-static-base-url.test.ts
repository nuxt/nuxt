import { readFile } from 'node:fs/promises'
import { fileURLToPath } from 'node:url'
import { buildNuxt, loadNuxt } from '@nuxt/kit'
import type { NuxtConfig } from 'nuxt/schema'
import { join } from 'pathe'
import { describe, expect, it, vi } from 'vitest'

import { isNitroV3, nitroMajor, runsOnceInMatrix } from './matrix'

const rootDir = fileURLToPath(new URL('./fixtures/spa', import.meta.url))

describe.skipIf(!runsOnceInMatrix)('static output base URLs', () => {
  it.skipIf(isNitroV3).each<[name: string, overrides: NuxtConfig, routes: string[], indexRoute: string]>([
    ['root enabled', {}, ['/'], '/'],
    ['both index routes configured', {}, ['/', '/index.html'], '/'],
    // eslint-disable-next-line @typescript-eslint/no-deprecated
    ['root ignored', { nitro: { prerender: { ignore: [/^\/$/] } } }, ['/'], '/index.html'],
    // eslint-disable-next-line @typescript-eslint/no-deprecated
    ['root ignored by function', { nitro: { prerender: { ignore: [(path: string) => path === '/'] } } }, ['/'], '/index.html'],
    ['root disabled by route rule', { routeRules: { '/': { prerender: false } } }, ['/'], '/index.html'],
  ])('renders index.html from a single route when %s', async (name, overrides, routes, indexRoute) => {
    const cacheDir = join(rootDir, 'node_modules/.cache/nuxt', `static-index-${name.replaceAll(' ', '-')}`)
    const indexRoutes: string[] = []
    const nuxt = await loadNuxt({
      cwd: rootDir,
      ready: true,
      overrides: {
        ...overrides,
        buildDir: join(cacheDir, 'build'),
        nitro: {
          ...overrides.nitro,
          static: true,
          // eslint-disable-next-line @typescript-eslint/no-deprecated
          prerender: { ...overrides.nitro?.prerender, routes },
          output: { dir: join(cacheDir, 'output') },
        },
        hooks: {
          'nitro:build:before' (nitro) {
            nitro.hooks.hook('prerender:generate', (route) => {
              if (route.fileName === '/index.html') { indexRoutes.push(route.route) }
            })
          },
        },
      },
    })
    try {
      await buildNuxt(nuxt)
    } finally {
      await nuxt.close()
    }
    expect(indexRoutes).toEqual([indexRoute])
  }, 240_000)

  it.each<[name: string, baseURL: string, overrides: NuxtConfig]>([
    ['relative-spa', './', { nitro: { static: true } }],
    ['relative-spa-preset', './', { nitro: { preset: 'static' } }],
    ['relative-ssr', './', { ssr: true, nitro: { static: true } }],
    ['absolute-spa', '/prefix/', { nitro: { static: true } }],
  ])('writes documents for %s with the %s base URL', async (name, baseURL, overrides) => {
    const cacheDir = join(rootDir, 'node_modules/.cache/nuxt', `static-base-${name}`)
    const outputDir = join(cacheDir, 'output')
    vi.stubEnv('NUXT_APP_BASE_URL', baseURL)
    try {
      const nuxt = await loadNuxt({
        cwd: rootDir,
        ready: true,
        overrides: {
          ...overrides,
          ...nitroMajor ? { _nitroMajor: nitroMajor } : {},
          buildDir: join(cacheDir, 'build'),
          nitro: { ...overrides.nitro, output: { dir: outputDir } },
        },
      })
      try {
        await buildNuxt(nuxt)
      } finally {
        await nuxt.close()
      }
    } finally {
      vi.unstubAllEnvs()
    }

    const publicDir = join(outputDir, 'public')
    for (const page of ['index.html', '200.html', '404.html']) {
      const html = await readFile(join(publicDir, page), 'utf-8')
      expect(html, page).toContain(`<script type="module" src="${baseURL}_nuxt/`)
      const src = html.match(/<script type="module" src="([^"]+)"/)?.[1]
      await expect(readFile(join(publicDir, src!.slice(baseURL.length)), 'utf-8')).resolves.toBeTruthy()
    }
  }, 240_000)
})
