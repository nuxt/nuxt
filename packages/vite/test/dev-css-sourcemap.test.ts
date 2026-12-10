import { fileURLToPath } from 'node:url'
import { rm } from 'node:fs/promises'
import { afterAll, describe, expect, it } from 'vitest'
import { buildNuxt, loadNuxt } from '@nuxt/kit'
import type { NuxtConfig } from '@nuxt/schema'
import type { ViteDevServer } from 'vite'

import { writeFiles } from './utils.ts'

const devTmpDir = fileURLToPath(new URL('./.tmp/dev-css-sourcemap', import.meta.url))

async function inspectDevCss (overrides: NuxtConfig = {}) {
  await writeFiles(devTmpDir, {
    'app/assets/style.css': '.external { color: rebeccapurple; }\n',
    'app/app.vue': [
      '<script setup>',
      'import \'~/assets/style.css\'',
      '</script>',
      '<template><div class="external sfc">hello</div></template>',
      '<style>.sfc { color: tomato; }</style>',
    ].join('\n'),
  })

  const servers: Partial<Record<'client' | 'ssr', ViteDevServer>> = {}
  const nuxt = await loadNuxt({
    cwd: devTmpDir,
    ready: true,
    dev: true,
    overrides: {
      compatibilityDate: 'latest',
      devtools: { enabled: false },
      ...overrides,
    },
  })
  nuxt.hook('vite:serverCreated', (viteServer, { isClient }) => {
    servers[isClient ? 'client' : 'ssr'] = viteServer
  })

  try {
    await buildNuxt(nuxt)
    const client = servers.client!
    await client.environments.client.transformRequest('/app.vue')
    const [cssFile, sfcStyle] = await Promise.all([
      client.environments.client.transformRequest('/assets/style.css'),
      client.environments.client.transformRequest('/app.vue?vue&type=style&index=0&lang.css'),
    ])
    return {
      client: client.environments.client.config.dev.sourcemap,
      ssr: (servers.ssr ?? client).environments.ssr!.config.dev.sourcemap,
      cssFile: cssFile?.code ?? '',
      sfcStyle: sfcStyle?.code ?? '',
    }
  } finally {
    await nuxt.close()
  }
}

describe('dev CSS sourcemaps', () => {
  afterAll(async () => {
    await rm(devTmpDir, { recursive: true, force: true })
  })

  it('enables CSS sourcemaps for the client, but not the server', async () => {
    const result = await inspectDevCss()

    expect(result.cssFile).toContain('sourceMappingURL=data:application/json;base64,')
    expect(result.sfcStyle).toContain('sourceMappingURL=data:application/json;base64,')
    expect(result.client).toEqual({ js: true, css: true })
    expect(result.ssr).toEqual({ js: true, css: false })
  }, 60_000)

  it('keeps client CSS sourcemaps with the Vite environment API', async () => {
    const result = await inspectDevCss({ experimental: { viteEnvironmentApi: true } })

    expect(result.cssFile).toContain('sourceMappingURL=data:application/json;base64,')
    expect(result.client).toEqual({ js: true, css: true })
    expect(result.ssr).toEqual({ js: true, css: false })
  }, 60_000)

  it('uses the Vite default from `compatibilityVersion: 5`', async () => {
    const result = await inspectDevCss({ future: { compatibilityVersion: 5 } })

    expect(result.cssFile).toContain('.external')
    expect(result.sfcStyle).toContain('.sfc')
    expect(result.cssFile).not.toContain('sourceMappingURL')
    expect(result.sfcStyle).not.toContain('sourceMappingURL')
    expect(result.client).toEqual({ js: true, css: false })
    expect(result.ssr).toEqual({ js: true, css: false })
  }, 60_000)

  it('allows enabling them with `vite.dev.sourcemap.css`', async () => {
    const result = await inspectDevCss({
      future: { compatibilityVersion: 5 },
      vite: { dev: { sourcemap: { css: true } } },
    })

    expect(result.client).toEqual({ js: true, css: true })
    expect(result.cssFile).toContain('sourceMappingURL=data:application/json;base64,')
  }, 60_000)
})
