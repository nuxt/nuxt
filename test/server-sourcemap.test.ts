import { spawn } from 'node:child_process'
import type { ChildProcess } from 'node:child_process'
import process from 'node:process'
import { fileURLToPath } from 'node:url'
import { getRandomPort } from 'get-port-please'
import { join } from 'pathe'
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'

import { copyFixture, editFixture, sourcePosition } from './fixture-copy'
import { isNitropack, runsOnceInMatrix } from './matrix'
import { buildInProcess } from './utils'

// TODO: enable under nitro v3, where the frame maps to the ssr environment chunk and not to the page
describe.skipIf(!runsOnceInMatrix || !isNitropack)('server source maps in a production build', () => {
  let fixtureURL: URL
  let server: ChildProcess | undefined
  let url: string
  const output = { text: '' }

  beforeAll(async () => {
    fixtureURL = copyFixture('server-page-css', 'server-sourcemap')
    const rootDir = fileURLToPath(fixtureURL)
    editFixture(rootDir).write('app/pages/boom.vue', `<script setup lang="ts">
const value = 1

throw new Error('boom from a built page')
</script>

<template>
  <div>{{ value }}</div>
</template>
`)
    const nodeEnv = process.env.NODE_ENV
    try {
      // Vite reads `isProduction` from NODE_ENV
      process.env.NODE_ENV = 'production'
      await buildInProcess(rootDir, { sourcemap: { server: true, client: false } })
    } finally {
      if (nodeEnv === undefined) {
        delete process.env.NODE_ENV
      } else {
        process.env.NODE_ENV = nodeEnv
      }
    }

    const port = await getRandomPort('127.0.0.1')
    url = `http://127.0.0.1:${port}`
    server = spawn(process.execPath, ['--enable-source-maps', join(rootDir, '.output/server/index.mjs')], {
      env: { ...process.env, HOST: '127.0.0.1', PORT: String(port) },
    })
    server.stdout?.on('data', (chunk: Buffer) => { output.text += chunk.toString() })
    server.stderr?.on('data', (chunk: Buffer) => { output.text += chunk.toString() })
    await vi.waitFor(() => fetch(url), { timeout: 30_000, interval: 100 })
  }, 240 * 1000)

  afterAll(() => {
    server?.kill()
  })

  it('maps an error thrown in a page to its line in the page source', async () => {
    const { line } = sourcePosition(fixtureURL, 'app/pages/boom.vue', 'throw new Error')

    expect((await fetch(`${url}/boom`)).status).toBe(500)
    await vi.waitFor(() => expect(output.text).toContain('boom from a built page'), { timeout: 10_000 })
    expect(output.text).toContain(`boom.vue:${line}:`)
  })
})
