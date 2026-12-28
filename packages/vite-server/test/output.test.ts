import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import type { Nuxt } from '@nuxt/schema'

import { writeStaticOutput } from '../src/output.ts'

describe('static output', () => {
  let rootDir: string

  beforeEach(async () => {
    rootDir = await mkdtemp(join(tmpdir(), 'nuxt-vite-server-output-'))
  })

  afterEach(async () => {
    await rm(rootDir, { recursive: true, force: true })
  })

  it('adds the CSP to every HTML file that was built, and not to public files', async () => {
    const dist = join(rootDir, 'dist')
    const write = async (file: string) => {
      await mkdir(join(file, '..'), { recursive: true })
      await writeFile(file, '<head></head>')
    }
    await Promise.all(['dist/index.html', 'dist/nested/about.html', 'public/public.html'].map(file => write(join(rootDir, file))))

    const csp = { reportOnly: false, nonce: true, directives: { 'default-src': ['\'self\''] } }
    const options = { app: {}, rootDir, srcDir: rootDir, csp, devServer: {}, dir: {}, _layers: [{ config: { rootDir, srcDir: rootDir } }] }
    await writeStaticOutput({ options } as unknown as Nuxt, dist)

    for (const file of ['index.html', '200.html', '404.html', 'nested/about.html']) {
      expect(await readFile(join(dist, file), 'utf-8'), file).toBe('<head><meta http-equiv="Content-Security-Policy" content="default-src \'self\'"></head>')
    }
    expect(await readFile(join(dist, 'public.html'), 'utf-8')).toBe('<head></head>')
  })
})
