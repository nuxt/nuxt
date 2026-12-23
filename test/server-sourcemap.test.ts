import { spawn } from 'node:child_process'
import type { ChildProcess } from 'node:child_process'
import process from 'node:process'
import { fileURLToPath } from 'node:url'
import { getRandomPort } from 'get-port-please'
import { join } from 'pathe'
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'

import { copyFixture, editFixture, sourcePosition } from './fixture-copy'
import { builder, isNitropack, isWebpack, projectSuffix, runsOncePerBuilderInMatrix } from './matrix'
import { buildInProcess } from './utils'

// webpack and rspack map compiled SFC code to itself rather than back to the `.vue` file,
// so their frames report the line in the compiled component
const mapsSfcLines = builder !== 'webpack' && builder !== 'rspack'

const runs = runsOncePerBuilderInMatrix && !(isNitropack && isWebpack)

describe.skipIf(!runs)('server source maps in a production build', () => {
  let fixtureURL: URL
  let server: ChildProcess | undefined
  let url: string
  const output = { text: '' }

  beforeAll(async () => {
    fixtureURL = copyFixture('server-page-css', `server-sourcemap-${projectSuffix}`)
    const rootDir = fileURLToPath(fixtureURL)
    editFixture(rootDir).write('app/boom.ts', `export function boom () {
  throw new Error('boom from a built page')
}
`)
    editFixture(rootDir).write('app/pages/boom.vue', `<script setup lang="ts">
import { boom } from '~/boom'

boom()
</script>

<template>
  <div>boom</div>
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

  it('maps an error thrown by the page to its line in the module that throws', async () => {
    const { line } = sourcePosition(fixtureURL, 'app/boom.ts', 'throw new Error')

    expect((await fetch(`${url}/boom`)).status).toBe(500)
    await vi.waitFor(() => expect(output.text).toContain('boom from a built page'), { timeout: 10_000 })
    expect(output.text).toContain(`boom.ts:${line}:`)
  })

  it.skipIf(!mapsSfcLines)('maps an error thrown in the page to its line in the page source', async () => {
    const { line } = sourcePosition(fixtureURL, 'app/pages/boom.vue', 'boom()')

    expect((await fetch(`${url}/boom`)).status).toBe(500)
    await vi.waitFor(() => expect(output.text).toContain('boom from a built page'), { timeout: 10_000 })
    expect(output.text).toContain(`boom.vue:${line}:`)
  })
})
