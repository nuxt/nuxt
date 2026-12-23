import { fileURLToPath, pathToFileURL } from 'node:url'
import { existsSync } from 'node:fs'
import { readFile } from 'node:fs/promises'
import { join } from 'pathe'
import { beforeAll, describe, expect, it } from 'vitest'
import { fetch } from '@nuxt/test-utils/e2e'

import { glob } from 'tinyglobby'

import { isDev, projectSuffix, runsOnceInMatrix, runsOncePerEnvInMatrix } from './matrix'
import { copyFixture, editFixture } from './fixture-copy'
import { buildInProcess, fixturePath, setupFixture } from './utils'
import { channelState, frameAt, renderErrorPage } from './dev-error-utils'

// workerd provides `node:async_hooks` and `node:diagnostics_channel`, and nothing else the
// render reaches for; these are what a node server would drag in
const NODE_SERVER_BUILTINS = new Set(['node:fs', 'node:fs/promises', 'node:http', 'node:https', 'node:net', 'node:path', 'node:stream', 'node:stream/promises', 'node:zlib'])

const rootDir = fixturePath('vite-server-cloudflare')
const workerDir = join(rootDir, '.output/nuxt_vite_server_cloudflare')
const publicDir = join(rootDir, '.output/public')

const runsDev = runsOncePerEnvInMatrix && isDev

const devFixtureURL = runsDev
  ? copyFixture('vite-server-cloudflare', `vite-server-cloudflare-${projectSuffix}`)
  : new URL('./fixtures/vite-server-cloudflare/', import.meta.url)

await setupFixture(devFixtureURL, runsDev)

function stylesheets (html: string): string[] {
  return Array.from(html.matchAll(/<link rel="stylesheet" href="([^"]+)"/g), match => match[1]!)
}

describe.skipIf(!runsDev)('pure vite dev server with a cloudflare deploy target', () => {
  it('renders the routes the worker passes to `#server-entry` in the worker runtime', async () => {
    const response = await fetch('/runtime', { headers: { accept: 'text/html' } })

    expect(response.status).toBe(200)
    expect(await response.text()).toMatch(/<p id="runtime">\s*Cloudflare-Workers\s*<\/p>/)
  })

  it('runs renderer plugins in the worker runtime', async () => {
    const html = await (await fetch('/about', { headers: { accept: 'text/html' } })).text()

    expect(html.match(/<meta name="renderer-runtime"[^>]*>/g)).toEqual(['<meta name="renderer-runtime" content="Cloudflare-Workers">'])
  })

  it('links the styles of a page the worker renders', async () => {
    for (let render = 0; render < 2; render++) {
      const links = stylesheets(await (await fetch('/styled', { headers: { accept: 'text/html' } })).text())

      expect(links.filter(href => href.endsWith('/app/pages/styled.vue?vue&type=style&index=0&lang.css'))).toHaveLength(1)
    }
  })

  it('updates stylesheet links when a worker page gains and loses a style block', async () => {
    const fixture = editFixture(fileURLToPath(devFixtureURL))
    const initial = '/app/pages/styled.vue?vue&type=style&index=0&lang.css'
    const added = '/app/pages/styled.vue?vue&type=style&index=1&lang.css'
    const pageStyles = async (suffix: string) => {
      const response = await fetch('/styled', { headers: { accept: 'text/html' } })
      expect(response.status).toBe(200)
      return stylesheets(await response.text()).filter(href => href.endsWith(suffix))
    }

    try {
      fixture.write('app/pages/styled.vue', fixture.read('app/pages/styled.vue') + '\n<style>\n#styled { font-weight: bold; }\n</style>\n')
      await expect.poll(() => pageStyles(added), { timeout: 10_000 }).toHaveLength(1)

      fixture.restore()
      await expect.poll(() => pageStyles(added), { timeout: 10_000 }).toHaveLength(0)
      expect(await pageStyles(initial)).toHaveLength(1)
    } finally {
      fixture.restore()
    }
  })

  it('reports errors raised by the app the worker renders', async () => {
    const { status, report } = await renderErrorPage('/boom')

    expect(status).toBe(500)
    expect(report.message).toBe('boom from a page the worker renders')
    expect(frameAt(report, 'app/pages/boom.vue')).toMatchObject({ type: 'app', line: 2 })
  })

  it('keeps the report open while another page renders, and retires it once the worker renders its page', async () => {
    const { report } = await renderErrorPage('/flaky')
    expect((await channelState('/flaky')).current?.id).toBe(report.id)

    await fetch('/about', { headers: { accept: 'text/html' } })
    await new Promise(resolve => setTimeout(resolve, 500))
    expect((await channelState('/flaky')).current?.id).toBe(report.id)

    const fixed = await fetch('/flaky', { headers: { 'accept': 'text/html', 'x-boom': 'fixed' } })
    expect(fixed.status).toBe(200)
    await expect.poll(async () => (await channelState('/flaky')).current?.id, { timeout: 5000 }).not.toBe(report.id)
  })
})

describe.skipIf(!runsOnceInMatrix)('pure vite build with a cloudflare deploy target', () => {
  let wrangler: { main: string, assets: { directory: string, not_found_handling: string } }
  let worker: { default: { fetch: (request: Request) => Promise<Response> } }
  const targets: Array<string | undefined> = []

  beforeAll(async () => {
    const nuxt = await buildInProcess(rootDir, { buildDir: join(rootDir, 'node_modules/.cache/nuxt/.nuxt-build') }, nuxt => targets.push(nuxt.serverBuild.target?.()))
    targets.push(nuxt.serverBuild.target?.())
    expect((nuxt as { _nitro?: unknown })._nitro).toBeUndefined()
    wrangler = JSON.parse(await readFile(join(workerDir, 'wrangler.json'), 'utf-8'))
    worker = await import(pathToFileURL(join(workerDir, 'index.js')).href)
  }, 240 * 1000)

  it('reports `cloudflare` as the deploy target before and after the build', () => {
    expect(targets).toEqual(['cloudflare', 'cloudflare'])
  })

  it('points the worker at the assets the builder wrote, and at itself for everything else', () => {
    expect(wrangler.assets).toMatchObject({
      directory: '../public',
      not_found_handling: 'none',
    })
  })

  it('writes the client build into the public directory of the output', async () => {
    await expect(readFile(join(publicDir, 'manifest.json'), 'utf-8')).rejects.toThrow()
    // the worker renders every route, so there is no document in front of it
    await expect(readFile(join(publicDir, 'index.html'), 'utf-8')).rejects.toThrow()
  })

  it('serves worker routes and renders everything else itself', async () => {
    const api = await worker.default.fetch(new Request('https://example.com/api/hello'))
    expect(await api.json()).toEqual({ message: 'hello from the worker' })

    const page = await worker.default.fetch(new Request('https://example.com/about'))
    expect(page.status).toBe(200)
    expect(await page.text()).toContain('<p id="about-page">')
  })

  it('bundles renderer plugins into the worker', async () => {
    const html = await (await worker.default.fetch(new Request('https://example.com/about'))).text()

    expect(html.match(/<meta name="renderer-runtime"[^>]*>/g)).toHaveLength(1)
  })

  it('renders against the client build, which has to be built before the worker', async () => {
    const html = await (await worker.default.fetch(new Request('https://example.com/about'))).text()
    const assets = [...html.matchAll(/(?:src|href)="(\/_nuxt\/[^"]+)"/g)].map(([, asset]) => asset!)

    expect(assets.length).toBeGreaterThan(0)
    for (const asset of assets) {
      expect(existsSync(join(publicDir, asset))).toBe(true)
    }
  })

  it('bundles the render for workerd, which has no node server to run', async () => {
    const files = await glob('**/*.js', { cwd: workerDir, absolute: true })
    const specifiers = new Set<string>()
    for (const file of files) {
      for (const [, specifier] of (await readFile(file, 'utf-8')).matchAll(/['"](node:[^'"]+)['"]/g)) {
        specifiers.add(specifier!)
      }
    }

    expect([...specifiers].filter(specifier => NODE_SERVER_BUILTINS.has(specifier))).toEqual([])
  })
})
