import { spawn } from 'node:child_process'
import type { ChildProcess } from 'node:child_process'
import { mkdirSync } from 'node:fs'
import { readFile } from 'node:fs/promises'
import process from 'node:process'
import { fileURLToPath } from 'node:url'
import { getRandomPort } from 'get-port-please'
import { join } from 'pathe'
import type { NuxtConfig } from 'nuxt/schema'
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'

import { copyFixture, editFixture } from './fixture-copy'
import { nitroMajor, runsOnceInMatrix } from './matrix'
import { buildInProcess } from './utils'

async function buildProbeApp (dest: string, overrides: NuxtConfig = {}) {
  const rootDir = fileURLToPath(copyFixture('minimal', dest))
  const fixture = editFixture(rootDir)
  mkdirSync(join(rootDir, 'server/api'), { recursive: true })
  fixture.write('app.vue', `<script setup lang="ts">
const config = useRuntimeConfig()
</script>

<template>
  <p data-testid="build-assets-dir">{{ config.app.buildAssetsDir }}</p>
  <p data-testid="build-id">{{ config.app.buildId }}</p>
</template>
`)
  fixture.write('server/api/app-config.get.ts', `import { defineEventHandler } from 'nitro/h3'
import { useRuntimeConfig } from 'nuxt/server'

export default defineEventHandler(() => useRuntimeConfig().app)
`)

  const nuxt = await buildInProcess(rootDir, { ...nitroMajor ? { _nitroMajor: nitroMajor } : {}, ...overrides })
  return {
    rootDir,
    buildId: nuxt.options.runtimeConfig.app.buildId!,
    buildAssetsDir: nuxt.options.app.buildAssetsDir,
  }
}

async function start (rootDir: string, env: Record<string, string>) {
  const port = await getRandomPort('127.0.0.1')
  const url = `http://127.0.0.1:${port}`
  const output = { text: '' }
  const server = spawn(process.execPath, [join(rootDir, '.output/server/index.mjs')], {
    env: { ...process.env, HOST: '127.0.0.1', PORT: String(port), ...env },
  })
  server.stdout?.on('data', (chunk: Buffer) => { output.text += chunk.toString() })
  server.stderr?.on('data', (chunk: Buffer) => { output.text += chunk.toString() })
  try {
    await vi.waitFor(() => fetch(url), { timeout: 30_000, interval: 100 })
  } catch (error) {
    server.kill()
    throw error
  }
  return { server, url, output }
}

describe.skipIf(!runsOnceInMatrix)('environment variables for values the build sets', () => {
  let rootDir: string
  let buildId: string
  let buildAssetsDir: string
  let server: ChildProcess | undefined
  let url: string
  let output: { text: string }

  beforeAll(async () => {
    ;({ rootDir, buildId, buildAssetsDir } = await buildProbeApp('app-build-constants'))
    ;({ server, url, output } = await start(rootDir, {
      NUXT_APP_BUILD_ASSETS_DIR: '/assets/',
      NUXT_APP_BUILD_ID: 'runtime-override',
    }))
  }, 240 * 1000)

  afterAll(() => {
    server?.kill()
  })

  it('serves the built assets under the build directory', async () => {
    const html = await (await fetch(url)).text()
    const assets = Array.from(html.matchAll(/(?:href|src)="(\/_nuxt\/[^"]+)"/g), match => match[1]!)

    expect(assets.length).toBeGreaterThan(0)
    expect(html).not.toContain('"/assets/')
    for (const asset of assets) {
      expect(await (await fetch(url + asset)).text()).toBe(await readFile(join(rootDir, '.output/public', asset), 'utf-8'))
      expect((await fetch(url + asset.replace(buildAssetsDir, '/assets/'))).headers.get('content-type')).not.toContain('javascript')
    }
  })

  it('keeps the build values in the runtime config', async () => {
    expect(await (await fetch(`${url}/api/app-config`)).json()).toMatchObject({
      buildAssetsDir,
      buildId,
    })
  })

  it('renders the build values and requests the manifest of this build', async () => {
    const html = await (await fetch(url)).text()

    expect(html).toContain(`data-testid="build-assets-dir">${buildAssetsDir}<`)
    expect(html).toContain(`data-testid="build-id">${buildId}<`)
    expect(html).not.toContain('runtime-override')
    expect((await fetch(`${url}${buildAssetsDir}builds/meta/${buildId}.json`)).status).toBe(200)
    expect((await fetch(`${url}${buildAssetsDir}builds/meta/runtime-override.json`)).status).toBe(404)
  })

  it('warns about each ignored environment variable', async () => {
    await vi.waitFor(() => expect(output.text).toContain('NUXT_E8021'))

    expect(output.text).toContain(`\`NUXT_APP_BUILD_ASSETS_DIR\` is set to \`/assets/\`, but \`app.buildAssetsDir\` is set when the app is built (\`${buildAssetsDir}\`)`)
    expect(output.text).toContain('`NUXT_APP_BUILD_ID` is set to `runtime-override`, but `app.buildId` is set when the app is built')
    expect(output.text.match(/NUXT_E8021/g)).toHaveLength(2)
  })

  it('warns about the values an object environment variable would have replaced', async () => {
    const probe = await start(rootDir, {
      NUXT_APP: '{"buildId":"other-build","buildAssetsDir":"/assets/","cdnURL":"https://cdn.example.com/"}',
    })
    try {
      expect(await (await fetch(`${probe.url}/api/app-config`)).json()).toMatchObject({
        buildAssetsDir,
        buildId,
        cdnURL: 'https://cdn.example.com/',
      })
      await vi.waitFor(() => expect(probe.output.text).toContain('NUXT_E8021'))
      expect(probe.output.text).toContain('`NUXT_APP` is set to `other-build`, but `app.buildId` is set when the app is built')
      expect(probe.output.text).toContain('`NUXT_APP` is set to `/assets/`, but `app.buildAssetsDir` is set when the app is built')
      expect(probe.output.text.match(/NUXT_E8021/g)).toHaveLength(2)
    } finally {
      probe.server.kill()
    }
  })
})

describe.skipIf(!runsOnceInMatrix)('a runtime config that disagrees with the build', () => {
  let server: ChildProcess | undefined
  let url: string
  let output: { text: string }

  beforeAll(async () => {
    const { rootDir } = await buildProbeApp('app-build-constants-runtime-config', {
      runtimeConfig: { app: { buildAssetsDir: '/assets/' } },
    })
    ;({ server, url, output } = await start(rootDir, {}))
  }, 240 * 1000)

  afterAll(() => {
    server?.kill()
  })

  it('serves the built directory and reports the value in the runtime config', async () => {
    const html = await (await fetch(url)).text()

    expect(html).toContain('"/_nuxt/')
    expect(html).toContain('data-testid="build-assets-dir">/assets/<')

    await vi.waitFor(() => expect(output.text).toContain('NUXT_E8022'))
    expect(output.text).toContain('`app.buildAssetsDir` is `/assets/` in the runtime config, but the app is built with `/_nuxt/`')
  })
})
