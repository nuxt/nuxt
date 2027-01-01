import { mkdtemp, realpath, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import type { Nuxt } from '@nuxt/schema'
import { join } from 'pathe'
import { createLogger, createServer } from 'vite'
import type { InlineConfig } from 'vite'
import { afterAll, describe, expect, it, onTestFinished, vi } from 'vitest'

import { ServerPreTransformPlugin } from '../src/plugins/server-pre-transform.ts'
import { writeFiles } from './utils.ts'

const root = await realpath(await mkdtemp(join(tmpdir(), 'nuxt-server-pre-transform-')))
afterAll(() => rm(root, { recursive: true, force: true }))

await writeFiles(root, {
  'entry.js': 'import "./static.js"\nimport "./broken.js"\nexport const load = () => import("./dynamic.js")',
  'static.js': 'import "./nested.js"',
  'nested.js': 'export {}',
  'dynamic.js': 'export {}',
  'broken.js': 'export {{',
  'styled.js': 'import "./style.css"\nimport "./nested.js"',
  'style.css': 'a { color: red }',
})

async function start (config: InlineConfig = {}) {
  const customLogger = createLogger('silent')
  const error = vi.spyOn(customLogger, 'error')
  const server = await createServer({
    root,
    configFile: false,
    customLogger,
    server: { middlewareMode: true, ws: false },
    plugins: [ServerPreTransformPlugin({ options: { dev: true } } as Nuxt)],
    ...config,
  })
  onTestFinished(() => server.close())
  const { ssr } = server.environments
  const isTransformed = async (url: string) => !!(await ssr.moduleGraph.getModuleByUrl(url))?.transformResult
  return { ssr, error, isTransformed }
}

describe('ServerPreTransformPlugin', () => {
  it('transforms static imports before they are requested', async () => {
    const { ssr, error, isTransformed } = await start()
    await ssr.transformRequest('/entry.js')
    await expect.poll(() => isTransformed('/nested.js')).toBe(true)
    await expect(isTransformed('/static.js')).resolves.toBe(true)
    await expect(isTransformed('/dynamic.js')).resolves.toBe(false)
    expect(error).not.toHaveBeenCalled()
  })

  it('leaves a module that has changed until it is requested', async () => {
    const { ssr, isTransformed } = await start()
    await ssr.transformRequest('/entry.js')
    await expect.poll(() => isTransformed('/nested.js')).toBe(true)

    ssr.moduleGraph.invalidateModule((await ssr.moduleGraph.getModuleByUrl('/nested.js'))!)
    await expect(isTransformed('/static.js')).resolves.toBe(false)
    await ssr.transformRequest('/entry.js')
    await ssr.warmupRequest('/static.js')
    await ssr.warmupRequest('/nested.js')
    await expect(isTransformed('/static.js')).resolves.toBe(false)
    await expect(isTransformed('/nested.js')).resolves.toBe(false)
  })

  it('leaves styles until they are requested', async () => {
    const { ssr, isTransformed } = await start()
    await ssr.transformRequest('/styled.js')
    await expect.poll(() => isTransformed('/nested.js')).toBe(true)
    await ssr.warmupRequest('/style.css')
    await expect(isTransformed('/style.css')).resolves.toBe(false)
  })

  it('can be disabled', async () => {
    const { ssr } = await start({ environments: { ssr: { dev: { preTransformRequests: false } } } })
    expect(ssr.config.dev.preTransformRequests).toBe(false)
  })
})
