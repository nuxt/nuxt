// @vitest-environment node
import { createHash, randomUUID } from 'node:crypto'
import { mkdir, rm } from 'node:fs/promises'
import { resolve } from 'pathe'
import { findWorkspaceDir } from 'pkg-types'
import { afterAll, describe, expect, it } from 'vitest'
import { streamingIifeCode } from 'unhead/stream/iife'
import { createApp, generateApp } from '../src/core/app.ts'
import { loadNuxt } from '../src/index.ts'

describe('unhead.config.mjs iifeChunkFileName', async () => {
  const repoRoot = await findWorkspaceDir()
  const rootDirs: string[] = []
  const expectedFileName = `streaming-iife.${createHash('sha256').update(streamingIifeCode).digest('hex').slice(0, 8)}.js`

  afterAll(async () => {
    await Promise.all(rootDirs.map(dir => rm(dir, { recursive: true, force: true })))
  })

  it.each([
    { prepare: true, dev: false, streaming: true, expected: undefined },
    { prepare: false, dev: true, streaming: true, expected: undefined },
    { prepare: false, dev: false, streaming: false, expected: undefined },
    { prepare: false, dev: false, streaming: true, expected: expectedFileName },
  ])('emits $expected when prepare=$prepare, dev=$dev, streaming=$streaming', async ({ prepare, dev, streaming, expected }) => {
    const rootDir = resolve(repoRoot, 'node_modules/.fixture', randomUUID())
    rootDirs.push(rootDir)
    await mkdir(rootDir, { recursive: true })

    const nuxt = await loadNuxt({
      cwd: rootDir,
      overrides: {
        pages: false,
        dev,
        _prepare: prepare,
        // `nuxt prepare` only renders this template to write it to disk
        debug: prepare ? { templates: 'write' } : false,
        experimental: { ssrStreaming: streaming },
      },
    })

    try {
      const app = nuxt.apps.default = createApp(nuxt)
      await generateApp(nuxt, app)

      const source = Object.entries(nuxt.vfs).find(([path]) => path.endsWith('/unhead.config.mjs'))?.[1]
      expect(source).toBeDefined()
      expect(source).toContain(`export const iifeChunkFileName = ${JSON.stringify(expected)}`)
    } finally {
      await nuxt.close()
    }
  })
})
