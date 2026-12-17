import { spawn } from 'node:child_process'
import type { ChildProcess } from 'node:child_process'
import { mkdirSync } from 'node:fs'
import { readFile } from 'node:fs/promises'
import process from 'node:process'
import { fileURLToPath } from 'node:url'
import { getRandomPort } from 'get-port-please'
import { join } from 'pathe'
import { glob } from 'tinyglobby'
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import type { NuxtConfig } from 'nuxt/schema'

import { copyFixture, editFixture } from './fixture-copy'
import { isNitropack, runsOnceInMatrix } from './matrix'
import { buildInProcess } from './utils'

async function buildProbe (dest: string, overrides: NuxtConfig) {
  const rootDir = fileURLToPath(copyFixture('minimal-pages', dest))
  const fixture = editFixture(rootDir)
  mkdirSync(join(rootDir, 'server/api'), { recursive: true })
  mkdirSync(join(rootDir, 'app/pages/nested'), { recursive: true })
  fixture.write('app/pages/index.vue', `<script setup lang="ts">
const base = useRouter().options.history.base
const { data } = await useFetch('/api/hello')
</script>

<template>
  <p data-testid="router-base">{{ base }}</p>
  <p data-testid="hello">{{ data?.hello }}</p>
  <NuxtLink to="/other" prefetch>other</NuxtLink>
</template>
`)
  fixture.write('app/pages/other.vue', '<template><p data-testid="other">other page</p></template>\n')
  fixture.write('app/pages/nested/index.vue', '<template><NuxtLink to="/other">nested</NuxtLink></template>\n')
  fixture.write('server/api/hello.ts', `import { defineEventHandler } from 'nuxt/server'

export default defineEventHandler(() => ({ hello: 'world' }))
`)
  fixture.write('server/api/app-config.get.ts', `import { defineEventHandler, useRuntimeConfig } from 'nuxt/server'

export default defineEventHandler(() => useRuntimeConfig().app)
`)
  fixture.write('server/api/global-fetch.ts', `import { defineEventHandler } from 'nuxt/server'

export default defineEventHandler(() => globalThis.$fetch('/api/hello'))
`)
  await buildInProcess(rootDir, isNitropack ? { ...overrides, server: { builder: '@nuxt/nitropack-server' } } : overrides)
  return rootDir
}

async function fetchThroughGlobal (base: string) {
  const res = await fetch(`${base}/api/global-fetch`)
  return { status: res.status, body: await res.text() }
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

async function clientBundle (rootDir: string) {
  const dir = join(rootDir, '.output/public/_nuxt')
  const files = await glob('**/*.js', { cwd: dir, absolute: true })
  return (await Promise.all(files.map(file => readFile(file, 'utf-8')))).join('\n')
}

describe.skipIf(!runsOnceInMatrix)('a base URL set at runtime', () => {
  let rootDir: string
  let server: ChildProcess | undefined
  let url: string
  let output: { text: string }

  beforeAll(async () => {
    rootDir = await buildProbe('app-base-url-ignored', { app: { baseURL: '/prefix/' } })
    ;({ server, url, output } = await start(rootDir, { NUXT_APP_BASE_URL: '/other/' }))
  }, 240 * 1000)

  afterAll(() => {
    server?.kill()
  })

  it('is ignored when `experimental.runtimeBaseURL` is off', async () => {
    const html = await (await fetch(`${url}/prefix/`)).text()

    expect(html).toContain('data-testid="router-base">/prefix<')
    expect(html).toContain('data-testid="hello">world<')
    expect(html).toContain('"/prefix/_nuxt/')
    expect(html).not.toContain('/other/')

    expect(await (await fetch(`${url}/prefix/api/app-config`)).json()).toMatchObject({ baseURL: '/prefix/' })
  })

  it('calls a server route through the global `$fetch`', async () => {
    expect(await fetchThroughGlobal(`${url}/prefix`)).toEqual({ status: 200, body: '{"hello":"world"}' })
  })

  it('leaves the built base URL in the client bundle', async () => {
    const bundle = await clientBundle(rootDir)

    expect(bundle).toMatch(/["'`]\/prefix\/["'`]/)
    expect(bundle).not.toContain('.app.baseURL')
  })

  it('warns, pointing at the option that allows a runtime base URL', async () => {
    await vi.waitFor(() => expect(output.text).toContain('NUXT_E8021'))

    expect(output.text).toContain('`NUXT_APP_BASE_URL` is set to `/other/`, but `app.baseURL` is set when the app is built (`/prefix/`)')
    expect(output.text).toContain('enable `experimental.runtimeBaseURL`')
  })
})

describe.skipIf(!runsOnceInMatrix)('a base URL set at runtime with `experimental.runtimeBaseURL`', () => {
  let rootDir: string
  let server: ChildProcess | undefined
  let url: string
  let output: { text: string }

  beforeAll(async () => {
    rootDir = await buildProbe('app-base-url-runtime', { experimental: { runtimeBaseURL: true } })
    ;({ server, url, output } = await start(rootDir, { NUXT_APP_BASE_URL: '/base/' }))
  }, 240 * 1000)

  afterAll(() => {
    server?.kill()
  })

  it('serves the app under the base URL', async () => {
    const html = await (await fetch(`${url}/base/`)).text()

    expect(html).toContain('data-testid="router-base">/base<')
    expect(html).toContain('data-testid="hello">world<')
    expect(html).toContain('"/base/_nuxt/')

    expect(await (await fetch(`${url}/base/api/app-config`)).json()).toMatchObject({ baseURL: '/base/' })
  })

  it('calls a server route through the global `$fetch`', async () => {
    expect(await fetchThroughGlobal(`${url}/base`)).toEqual({ status: 200, body: '{"hello":"world"}' })
  })

  it('does not warn about the base URL', () => {
    expect(output.text).not.toContain('NUXT_E8021')
  })
})

describe.skipIf(!runsOnceInMatrix)('a relative build base URL', () => {
  let rootDir: string
  let server: ChildProcess | undefined
  let url: string

  beforeAll(async () => {
    rootDir = await buildProbe('app-base-url-relative', { app: { baseURL: './' } })
    ;({ server, url } = await start(rootDir, {}))
  }, 240 * 1000)

  afterAll(() => {
    server?.kill()
  })

  it('serves the app at the root and resolves SSR requests against it', async () => {
    const html = await (await fetch(`${url}/`)).text()

    // the router base is the root rather than `./`, which no route resolves against
    expect(['', '/']).toContain(html.match(/data-testid="router-base">([^<]*)</)?.[1])
    expect(html).toContain('data-testid="hello">world<')
    expect(html).toContain('href="/other"')
    expect(html).not.toContain('/./')

    const nested = await (await fetch(`${url}/nested/`)).text()
    expect(nested).toContain('href="/other"')
    expect(nested).not.toContain('/./')

    expect(await (await fetch(`${url}/api/app-config`)).json()).toMatchObject({ baseURL: '/' })
  })

  it('does not warn when the same relative base is set again at runtime', async () => {
    const probe = await start(rootDir, { NUXT_APP_BASE_URL: './' })
    try {
      expect(await (await fetch(`${probe.url}/api/app-config`)).json()).toMatchObject({ baseURL: '/' })
      expect(probe.output.text).not.toContain('NUXT_E8021')
    } finally {
      probe.server.kill()
    }
  })
})

describe.skipIf(!runsOnceInMatrix)('a runtime config that disagrees with the build base URL', () => {
  let server: ChildProcess | undefined
  let url: string
  let output: { text: string }

  beforeAll(async () => {
    const rootDir = await buildProbe('app-base-url-runtime-config', {
      app: { baseURL: '/prefix/' },
      runtimeConfig: { app: { baseURL: '/other/' } },
    })
    ;({ server, url, output } = await start(rootDir, {}))
  }, 240 * 1000)

  afterAll(() => {
    server?.kill()
  })

  it('serves the app under the built base and reports the runtime config value', async () => {
    const html = await (await fetch(`${url}/prefix/`)).text()

    expect(html).toContain('data-testid="router-base">/prefix<')
    expect(html).toContain('data-testid="hello">world<')

    await vi.waitFor(() => expect(output.text).toContain('NUXT_E8022'))
    expect(output.text).toContain('`app.baseURL` is `/other/` in the runtime config, but the app is built with `/prefix/`')
    expect(await (await fetch(`${url}/prefix/api/app-config`)).json()).toMatchObject({ baseURL: '/other/' })
  })

  it('calls a server route through the global `$fetch`', async () => {
    expect(await fetchThroughGlobal(`${url}/prefix`)).toEqual({ status: 200, body: '{"hello":"world"}' })
  })
})
