import { mkdir, rm, writeFile } from 'node:fs/promises'
import { randomUUID } from 'node:crypto'
import { afterEach, describe, expect, it } from 'vitest'
import { join, resolve } from 'pathe'
import { findWorkspaceDir } from 'pkg-types'
import { defineNuxtModule } from '@nuxt/kit'
import type { Nuxt, NuxtConfig } from 'nuxt/schema'
import type { Unimport } from 'unimport'
import { createApp } from '../src/core/app.ts'
import { loadNuxt } from '../src/index.ts'

const repoRoot = await findWorkspaceDir()
const fixtures: string[] = []

afterEach(async () => {
  await Promise.all(fixtures.splice(0).map(dir => rm(dir, { recursive: true, force: true })))
})

async function loadFixture (pages: string[], overrides: NuxtConfig) {
  const rootDir = resolve(repoRoot, 'node_modules/.fixture', randomUUID())
  fixtures.push(rootDir)
  await mkdir(join(rootDir, 'app/pages'), { recursive: true })
  await writeFile(join(rootDir, 'nuxt.config.ts'), 'export default {}')
  for (const page of pages) {
    await writeFile(join(rootDir, 'app/pages', page), page.endsWith('.vue') ? '<template><div /></template>' : '# Page')
  }
  return loadNuxt({ cwd: rootDir, overrides })
}

async function resolvePagePaths (nuxt: Nuxt) {
  const app = nuxt.apps.default = createApp(nuxt)
  await nuxt.callHook('app:templates', app)
  return app.pages?.map(page => page.path).sort()
}

describe('pages module options', () => {
  it('includes extensions added by modules in the default pattern', async () => {
    const nuxt = await loadFixture(['index.vue', 'post.md'], {
      modules: [defineNuxtModule({ setup (_, nuxt) { nuxt.options.extensions.push('.md') } })],
    })
    try {
      expect(nuxt.options.pages.pattern).toEqual([`**/*{${nuxt.options.extensions.join(',')}}`])
      expect(await resolvePagePaths(nuxt)).toEqual(['/', '/post'])
    } finally {
      await nuxt.close()
    }
  })

  it('accepts a pattern string assigned by a module', async () => {
    const nuxt = await loadFixture(['index.vue', 'about.vue'], {
      modules: [defineNuxtModule({ setup (_, nuxt) { (nuxt.options.pages as { pattern: unknown }).pattern = 'index.vue' } })],
    })
    try {
      expect(nuxt.options.pages.pattern).toEqual(['index.vue'])
      expect(await resolvePagePaths(nuxt)).toEqual(['/'])
    } finally {
      await nuxt.close()
    }
  })

  it('accepts a boolean assigned by a module', async () => {
    const nuxt = await loadFixture(['index.vue'], {
      modules: [defineNuxtModule({ setup (_, nuxt) { (nuxt.options as { pages: unknown }).pages = false } })],
    })
    try {
      expect(nuxt.options.pages.enabled).toBe(false)
      expect(nuxt.options.pages.pattern).toEqual([`**/*{${nuxt.options.extensions.join(',')}}`])
    } finally {
      await nuxt.close()
    }
  })
})

describe('imports module options', () => {
  it('keeps the build directory and `#imports` when a module replaces them', async () => {
    let ctx: Unimport | undefined
    const nuxt = await loadFixture([], {
      modules: [defineNuxtModule({
        setup (_, nuxt) {
          nuxt.options.imports.transform.include = [/foo/]
          nuxt.options.imports.virtualImports = ['#custom']
          nuxt.hook('imports:context', (context) => { ctx = context })
        },
      })],
    })
    try {
      const options = ctx!.getInternalContext().options as { transform: { include: RegExp[] }, virtualImports: string[] }
      const buildDirPattern = options.transform.include.at(-1)!
      expect(options.transform.include).toContainEqual(/foo/)
      expect(buildDirPattern.test(join(nuxt.options.buildDir, 'components.plugin.mjs'))).toBe(true)
      expect(buildDirPattern.test(`${nuxt.options.buildDir}-foo/components.plugin.mjs`)).toBe(false)
      expect(options.virtualImports).toEqual(['#custom', '#imports'])
    } finally {
      await nuxt.close()
    }
  })
})
