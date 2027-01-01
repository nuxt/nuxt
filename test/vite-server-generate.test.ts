import { createServer } from 'node:http'
import type { Server } from 'node:http'
import { createReadStream, existsSync, statSync } from 'node:fs'
import { readFile } from 'node:fs/promises'
import { extname, join } from 'pathe'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { glob } from 'tinyglobby'
import { unflatten } from 'devalue'
import { chromium } from 'playwright-core'

import { runsOnceInMatrix } from './matrix'
import { buildInProcess, fixturePath } from './utils'

const CONTENT_TYPES: Record<string, string> = {
  '.html': 'text/html;charset=utf-8',
  '.js': 'text/javascript',
  '.css': 'text/css',
  '.json': 'application/json',
}

function serveStatically (dir: string): Promise<{ origin: string, close: () => Promise<void> }> {
  const server: Server = createServer((request, response) => {
    const path = new URL(request.url!, 'http://localhost').pathname
    const candidates = [join(dir, path), join(dir, path, 'index.html'), join(dir, '404.html')]
    const file = candidates.find(candidate => existsSync(candidate) && statSync(candidate).isFile())
    if (!file) {
      response.writeHead(404).end()
      return
    }
    response.writeHead(file.endsWith('404.html') ? 404 : 200, { 'content-type': CONTENT_TYPES[extname(file)] || 'application/octet-stream' })
    createReadStream(file).pipe(response)
  })

  return new Promise((resolve) => {
    server.listen(0, '127.0.0.1', () => {
      const { port } = server.address() as { port: number }
      resolve({
        origin: `http://127.0.0.1:${port}`,
        close: () => new Promise<void>(done => server.close(() => done())),
      })
    })
  })
}

const rootDir = fixturePath('vite-server-generate')
const buildDir = join(rootDir, 'node_modules/.cache/nuxt/.nuxt-build')
const outputDir = join(rootDir, 'node_modules/.cache/nuxt/.output-generate')
const publicDir = join(outputDir, 'public')

function read (path: string) {
  return readFile(join(publicDir, path), 'utf-8')
}

describe.skipIf(!runsOnceInMatrix)('pure vite prerendered build', () => {
  let files: string[]
  const targets: Array<string | undefined> = []
  const prerender: Array<[string, any]> = []

  beforeAll(async () => {
    const nuxt = await buildInProcess(rootDir, {
      buildDir,
      nitro: { static: true, output: { dir: outputDir } },
    }, (nuxt) => {
      targets.push(nuxt.serverBuild.target?.())
      for (const hook of ['build:prerender:start', 'build:prerender:route', 'build:prerender:done'] as const) {
        nuxt.hook(hook, (payload: any) => { prerender.push([hook, payload]) })
      }
    })
    targets.push(nuxt.serverBuild.target?.())
    expect((nuxt as { _nitro?: unknown })._nitro).toBeUndefined()

    files = (await glob('**/*', { cwd: publicDir })).sort()
  }, 240 * 1000)

  it('reports no deploy target', () => {
    expect(targets).toEqual([undefined, undefined])
  })

  it('reports the prerendered routes through the build hooks', () => {
    expect(prerender[0]).toEqual(['build:prerender:start', { routes: expect.any(Number) }])
    expect(prerender.at(-1)).toEqual(['build:prerender:done', { duration: expect.any(Number), written: expect.any(Number), failed: [] }])

    const routes = prerender.filter(([hook]) => hook === 'build:prerender:route').map(([, route]) => route)
    expect(routes).toContainEqual({ route: '/about', duration: expect.any(Number), total: expect.any(Number), skipped: false, fileName: 'about/index.html' })
    const totals = routes.map(route => route.total)
    expect(totals).toEqual([...totals].sort((a, b) => a - b))
    expect(totals.at(-1)).toBeGreaterThan(prerender[0]![1].routes)
    expect(totals.at(-1)).toBeGreaterThanOrEqual(routes.length)
    expect(prerender.at(-1)![1].written).toBe(routes.filter(route => route.fileName).length)
    expect(routes.filter(route => route.fileName).map(route => route.fileName).sort()).toEqual(expect.arrayContaining(files.filter(file => file.endsWith('.html'))))
  })

  it('writes an html file per prerendered route', () => {
    expect(files.filter(file => file.endsWith('.html'))).toEqual([
      '200.html',
      '404.html',
      'about/index.html',
      'blog/crawled/index.html',
      'hinted/from-hint/index.html',
      'hinted/from-link/index.html',
      'index.html',
      'links/index.html',
      'redirected/index.html',
      'rules/no-scripts/index.html',
      'rules/prerendered/index.html',
      'rules/spa/index.html',
    ])
  })

  it('honours the rules matched for a route it prerenders', async () => {
    const spa = await read('rules/spa/index.html')
    expect(spa).not.toContain('id="rules-spa"')
    expect(spa).toContain('data-ssr="false"')

    const noScripts = await read('rules/no-scripts/index.html')
    expect(noScripts).toContain('id="rules-no-scripts"')
    expect(noScripts).not.toContain('<script type="module"')
  })

  it('server-renders each route it wrote', async () => {
    expect(await read('index.html')).toContain('<h1>vite-server-generate</h1>')
    expect(await read('index.html')).toContain('<p id="async-data">from useAsyncData</p>')
    expect(await read('about/index.html')).toContain('<title>About</title>')
    expect(await read('about/index.html')).toContain('<p id="about">about data</p>')
    expect(await read('rules/prerendered/index.html')).toContain('id="rules-prerendered"')
  })

  it('follows `prerenderRoutes()` hints to reach a dynamic route', async () => {
    expect(await read('hinted/from-hint/index.html')).toContain('hint from-hint')
  })

  it('prerenders the target of a custom NuxtLink that renders no anchor', async () => {
    const html = await read('hinted/from-link/index.html')
    expect(html).toContain('hinted from a custom link')
    expect(await read('index.html')).not.toContain('href="/hinted/from-link"')
    expect(await read('index.html')).toContain('href="https://example.com"')
  })

  it('follows links in the rendered html to reach a dynamic route', async () => {
    expect(await read('blog/crawled/index.html')).toContain('blog post crawled')
  })

  it('writes a redirect where a static host will follow it', async () => {
    expect(await read('redirected/index.html')).toBe('<!DOCTYPE html><html><head><meta http-equiv="refresh" content="0; url=/about"></head></html>')
  })

  it('ignores links that cannot become a static file', () => {
    expect(files.filter(file => file.includes('price'))).toEqual([])
    expect(files.filter(file => file.includes('?'))).toEqual([])
  })

  it('skips routes the configuration excludes', () => {
    expect(files).not.toContain('ignored/index.html')
    expect(files).not.toContain('rules/ignored/index.html')
    expect(files).not.toContain('ignored/_payload.json')
    expect(files).not.toContain('rules/ignored/_payload.json')
  })

  it('writes a payload beside each prerendered route', async () => {
    expect(files.filter(file => file.endsWith('_payload.json'))).toEqual([
      '_payload.json',
      'about/_payload.json',
      'blog/crawled/_payload.json',
      'hinted/from-hint/_payload.json',
      'hinted/from-link/_payload.json',
      'links/_payload.json',
      'rules/no-scripts/_payload.json',
      'rules/prerendered/_payload.json',
    ])

    const { buildId, payload } = JSON.parse(await read('about/_payload.json')) as { buildId: string, payload: any[] }
    expect(unflatten(payload, { ShallowReactive: value => value }).data.about).toBe('about data')
    expect(buildId).toEqual(expect.any(String))
    expect(await read('about/index.html')).toContain(`data-src="/about/_payload.json?_b=${buildId}"`)
  })

  it('points the document at the payload the client loads on hydration', async () => {
    const html = await read('about/index.html')

    expect(html).toContain('data-src="/about/_payload.json')
    expect(html).toContain('rel="preload" as="fetch" crossorigin="anonymous" href="/about/_payload.json')
  })

  it('writes the spa fallbacks a static host serves unknown paths from', async () => {
    for (const file of ['200.html', '404.html']) {
      const html = await read(file)
      expect(html).toContain('<div id="__nuxt"></div>')
      expect(html).toContain('data-ssr="false"')
    }
  })

  it('lists the prerendered routes in the app manifest', async () => {
    const [meta] = await glob('_nuxt/builds/meta/*.json', { cwd: publicDir })
    const manifest = JSON.parse(await read(meta!)) as { id: string, prerendered: string[] }

    expect(manifest.prerendered.sort()).toEqual([
      '/',
      '/about',
      '/blog/crawled',
      '/hinted/from-hint',
      '/hinted/from-link',
      '/links',
      '/rules/no-scripts',
    ])
    expect(JSON.parse(await read('_nuxt/builds/latest.json'))).toMatchObject({ id: manifest.id })
  })

  it('copies the public directory into the output', async () => {
    expect(await read('static.txt')).toContain('static-asset')
  })

  it('leaves nothing but the static site in the output', () => {
    expect(existsSync(join(outputDir, 'server'))).toBe(false)
    expect(files).not.toContain('manifest.json')
  })

  it('writes the same routes as the same fixture generated with nitro', async () => {
    const nitroOutputDir = join(rootDir, 'node_modules/.cache/nuxt/.output-nitro-generate')
    await buildInProcess(rootDir, {
      buildDir: join(rootDir, 'node_modules/.cache/nuxt/.nuxt-nitro-build'),
      server: { builder: 'nitro' },
      nitro: { static: true, output: { dir: nitroOutputDir } },
    })

    const toRoutes = (found: string[]) => new Set(found.map(file => '/' + file.replace(/(?:^|\/)(?:index\.html|_payload\.json)$/, '').replace(/\.html$/, '')))
    const prerendered = toRoutes(files)

    for (const route of toRoutes(await glob(['**/*.html', '**/_payload.json'], { cwd: join(nitroOutputDir, 'public') }))) {
      expect(prerendered).toContain(route)
    }

    const cachedRoute = await readFile(join(nitroOutputDir, 'public/rules/prerendered/index.html'), 'utf-8')
    expect(cachedRoute).toMatch(/data-src="\/rules\/prerendered\/_payload\.json\?_b=[^"]+"/)
  }, 240 * 1000)
})

describe.skipIf(!runsOnceInMatrix)('prerendered output served statically', () => {
  let host: Awaited<ReturnType<typeof serveStatically>>
  let browser: Awaited<ReturnType<typeof chromium.launch>>

  beforeAll(async () => {
    host = await serveStatically(publicDir)
    browser = await chromium.launch()
  }, 120 * 1000)

  afterAll(async () => {
    await browser?.close()
    await host?.close()
  })

  it('hydrates the prerendered document and navigates with the prerendered payloads', async () => {
    const page = await browser.newPage()
    const payloadRequests: string[] = []
    page.on('request', request => void (request.url().includes('_payload.json') && payloadRequests.push(new URL(request.url()).pathname)))

    await page.goto(host.origin, { waitUntil: 'networkidle' })
    expect(await page.locator('#async-data').textContent()).toContain('from useAsyncData')

    await page.locator('#about-link').click()
    await page.waitForSelector('#about')
    expect(await page.locator('#about').textContent()).toContain('about data')
    expect(payloadRequests).toContain('/about/_payload.json')

    expect(await page.evaluate(() => document.querySelectorAll('#__nuxt').length)).toBe(1)
    await page.close()
  }, 120 * 1000)

  it('does not warm up the app manifest on load but fetches it on navigation', async () => {
    const page = await browser.newPage()
    const manifestRequests: string[] = []
    page.on('request', request => void (request.url().includes('/_nuxt/builds/meta/') && manifestRequests.push(new URL(request.url()).pathname)))

    await page.goto(`${host.origin}/about`, { waitUntil: 'networkidle' })
    expect(await page.locator('#about').textContent()).toContain('about data')

    // Idle long enough that a 1s-delayed ready callback would have fired.
    await page.waitForTimeout(1500)
    expect(manifestRequests).toEqual([])

    const manifestResponse = page.waitForResponse(response => new URL(response.url()).pathname.startsWith('/_nuxt/builds/meta/'))
    await page.evaluate(() => (window.useNuxtApp!() as unknown as { $router: { push: (to: string) => void } }).$router.push('/'))
    expect((await manifestResponse).ok()).toBe(true)
    await page.waitForSelector('#async-data')
    expect(await page.locator('#async-data').textContent()).toContain('from useAsyncData')
    expect(new URL(page.url()).pathname).toBe('/')

    await page.close()
  }, 120 * 1000)
})
