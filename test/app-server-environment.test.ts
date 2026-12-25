import { existsSync } from 'node:fs'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { beforeAll, describe, expect, it } from 'vitest'
import { join } from 'pathe'
import { buildNuxt, loadNuxt } from '@nuxt/kit'

import { builder, isBuilt, projectSuffix, runsOncePerBuilderInMatrix } from './matrix'

const rootDir = fileURLToPath(new URL('./fixtures/app-server-environment', import.meta.url))

// webpack and the rspack builder have no environments beyond client and server
const supportsEnvironments = builder === 'vite' || builder === 'rsbuild'

describe.skipIf(!supportsEnvironments || !isBuilt || !runsOncePerBuilderInMatrix)('app server environment declared by a module', () => {
  const buildDir = join(rootDir, `node_modules/.cache/nuxt/.nuxt-${projectSuffix}`)
  let html: string

  beforeAll(async () => {
    const nuxt = await loadNuxt({
      cwd: rootDir,
      ready: true,
      overrides: {
        buildDir,
        nitro: { output: { dir: join(rootDir, `node_modules/.cache/nuxt/.output-${projectSuffix}`) } },
      },
    })
    try {
      await buildNuxt(nuxt)
    } finally {
      await nuxt.close()
    }
    const { render } = await import(pathToFileURL(join(buildDir, 'og/entry.mjs')).href) as { render: () => Promise<string> }
    html = await render()
  }, 240 * 1000)

  it('builds the environment', () => {
    expect(existsSync(join(buildDir, 'og/entry.mjs'))).toBe(true)
  })

  // without the declaration, `render()` throws because `useOgTitle` is never imported
  it('applies auto-imports in the environment', () => {
    expect(html).toContain('auto-imported title')
  })

  it('applies component auto-registration in the environment', () => {
    expect(html).toContain('<span class="og-badge">auto-registered badge</span>')
  })

  it('installs a plugin registered with `env` in the named environment', () => {
    expect(html).toContain('only in og')
  })
})
