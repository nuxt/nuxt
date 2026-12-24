import { createServer } from 'node:http'
import { fileURLToPath } from 'node:url'
import { mkdir, readFile, writeFile } from 'node:fs/promises'
import { extname, join } from 'pathe'
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import { chromium } from 'playwright-core'

import { copyFixture } from './fixture-copy'
import { runsOnceInMatrix } from './matrix'
import { buildInProcess, parseData } from './utils'

describe.skipIf(!runsOnceInMatrix)('static build with `SOURCE_DATE_EPOCH`', () => {
  let publicDir: string

  beforeAll(async () => {
    const rootDir = fileURLToPath(copyFixture('minimal', 'source-date-epoch'))
    publicDir = join(rootDir, '.output/public')
    vi.stubEnv('SOURCE_DATE_EPOCH', '1700000000')
    try {
      await buildInProcess(rootDir, { nitro: { static: true } })
    } finally {
      vi.unstubAllEnvs()
    }
  }, 240 * 1000)

  it('uses it for `prerenderedAt` in prerendered pages', async () => {
    const html = await readFile(join(publicDir, 'index.html'), 'utf-8')
    expect(parseData(html).script.prerenderedAt).toBe(1_700_000_000_000)
  })

  it('uses it for the app manifest timestamp', async () => {
    const latest = JSON.parse(await readFile(join(publicDir, '_nuxt/builds/latest.json'), 'utf-8'))
    expect(latest.timestamp).toBe(1_700_000_000_000)
  })
})

describe.skipIf(!runsOnceInMatrix)('static build with `SOURCE_DATE_EPOCH=0`', () => {
  let origin: string
  let close: () => Promise<void>

  beforeAll(async () => {
    const rootDir = fileURLToPath(copyFixture('minimal', 'source-date-epoch-zero'))
    await writeFile(join(rootDir, 'app.vue'), '<template><NuxtPage /></template>')
    await mkdir(join(rootDir, 'pages'))
    await writeFile(join(rootDir, 'pages/index.vue'), `<template><div id="query" :style="{ color: $route.query.active?.[0] === 'true' ? 'red' : 'blue' }">{{ $route.query.active?.[0] }}</div></template>`)
    vi.stubEnv('SOURCE_DATE_EPOCH', '0')
    try {
      await buildInProcess(rootDir, { pages: true, nitro: { static: true } })
    } finally {
      vi.unstubAllEnvs()
    }

    const publicDir = join(rootDir, '.output/public')
    const server = createServer(async (request, response) => {
      const path = new URL(request.url!, 'http://localhost').pathname
      const file = join(publicDir, path.endsWith('/') ? `${path}index.html` : path)
      const contents = await readFile(file).catch(() => undefined)
      response.writeHead(contents ? 200 : 404, { 'content-type': extname(file) === '.js' ? 'text/javascript' : 'text/html' }).end(contents)
    })
    await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve))
    origin = `http://127.0.0.1:${(server.address() as { port: number }).port}`
    close = () => new Promise(resolve => server.close(() => resolve()))
  }, 240 * 1000)

  afterAll(() => close?.())

  it('hydrates a prerendered page requested with a different query', async () => {
    const browser = await chromium.launch()
    try {
      const page = await browser.newPage()
      await page.goto(`${origin}/?active=true`)
      await page.waitForFunction(() => window.useNuxtApp?.() && !window.useNuxtApp!().isHydrating)
      expect(await page.innerText('#query')).toBe('true')
      expect(await page.$eval('#query', e => getComputedStyle(e).color)).toBe('rgb(255, 0, 0)')
    } finally {
      await browser.close()
    }
  })
})
