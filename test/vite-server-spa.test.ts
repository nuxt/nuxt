import { existsSync } from 'node:fs'
import { readFile, rm } from 'node:fs/promises'
import { join } from 'pathe'
import { beforeAll, describe, expect, it } from 'vitest'
import { $fetch, fetch } from '@nuxt/test-utils/e2e'

import { isDev, runsOnceInMatrix, runsOncePerEnvInMatrix } from './matrix'
import { buildInProcess, fixturePath, setupFixture } from './utils'
import { withDiagnosticsAsync } from './capture-console.ts'

const rootDir = fixturePath('vite-server-spa')

const runsDev = runsOncePerEnvInMatrix && isDev

await setupFixture('vite-server-spa', runsDev)

function expectConfiguredHead (html: string) {
  expect(html).toContain('<meta name="description" content="A static SPA for Nuxt">')
  expect(html).toMatch(/<script>window\.__critical = true<\/script><script>window\.__late = true<\/script>[\s\S]*<\/head>/)
  expect(html).toMatch(/<body[\s\S]*<script>window\.__NUXT__=.*<\/script><script>window\.__bodyClose = true<\/script>/)
}

describe.skipIf(!runsDev)('pure vite dev server', () => {
  it('serves the SPA shell for a navigation request', async () => {
    const html = await $fetch<string>('/', { headers: { accept: 'text/html' } })
    expect(html).toContain('<div id="__nuxt">')
    expect(html).toContain('window.__NUXT__=')
    // injected by vite's own `transformIndexHtml`, along with the html transforms of
    // every configured plugin
    expect(html).toContain('/_nuxt/@vite/client')
  })

  it('serves the head configured in `app.head`', async () => {
    expectConfiguredHead(await $fetch<string>('/', { headers: { accept: 'text/html' } }))
  })

  it('serves the same shell for a client-only route', async () => {
    expect(await $fetch<string>('/about', { headers: { accept: 'text/html' } })).toContain('<div id="__nuxt">')
  })

  it('renders the shell through renderer plugins for each navigation', async () => {
    const html = await $fetch<string>('/about', { headers: { accept: 'text/html' } })
    expect(html.match(/<meta name="renderer-plugin"[^>]*>/g)).toEqual(['<meta name="renderer-plugin" content="request /about">'])
    expect(html).toContain('<meta name="renderer-plugin-config" content="hello from runtime config">')
    expect(html).toMatch(/<body[^>]* data-renderer-plugin>/)
    expect(html).toContain('<!-- renderer-document --></body>')
  })

  it('serves files from the public directory', async () => {
    expect(await $fetch<string>('/static.txt')).toContain('static-asset')
  })

  it('serves client modules from the build assets directory', async () => {
    expect(await $fetch<string>('/_nuxt/@vite/client')).toContain('createHotContext')
  })

  it('adds the dev error badge to the shell, and serves the channel it connects to', async () => {
    const html = await $fetch<string>('/', { headers: { accept: 'text/html' } })
    expect(html).toMatch(/<script defer src="\/__nuxt_dev__\/error\/badge\.js[^"]*"><\/script>[\s\S]*<\/head>/)

    const res = await fetch('/__nuxt_dev__/error/history/unknown-report')
    expect(res.status).toBe(404)
    expect(res.headers.get('content-type')).toContain('application/json')
  })
})

describe.skipIf(!runsOnceInMatrix)('pure vite static SPA build', () => {
  const configuredDir = join(rootDir, 'node_modules/.cache/nuxt/.client-outdir-override')
  const outputDir = join(rootDir, 'node_modules/.cache/nuxt/.output-build')
  const publicDir = join(outputDir, 'public')
  let html: string
  const targets: Array<string | undefined> = []

  beforeAll(async () => {
    await Promise.all([configuredDir, outputDir].map(dir => rm(dir, { recursive: true, force: true })))
    // built in-process rather than through the CLI, so the suite also covers a build
    // that never initialises a server
    // its own build directory, so a concurrently running dev project cannot rewrite the
    // output between the build and the assertions
    const nuxt = await withDiagnosticsAsync(() => buildInProcess(rootDir, {
      buildDir: join(rootDir, 'node_modules/.cache/nuxt/.nuxt-build'),
      nitro: { output: { dir: outputDir } },
      // client build options the builder has to override
      vite: {
        $client: {
          build: {
            outDir: configuredDir,
            rolldownOptions: { input: join(rootDir, 'app/app.vue') },
          },
        },
      },
    }, nuxt => targets.push(nuxt.serverBuild.target?.())), ['NUXT_B7024', 'NUXT_B7025'])
    targets.push(nuxt.serverBuild.target?.())
    expect((nuxt as { _nitro?: unknown })._nitro).toBeUndefined()
    html = await readFile(join(publicDir, 'index.html'), 'utf-8')
  }, 240 * 1000)

  it('reports no deploy target', () => {
    expect(targets).toEqual([undefined, undefined])
  })

  it('writes the client build to the public directory of the output, not the configured `outDir`', () => {
    expect(existsSync(configuredDir)).toBe(false)
  })

  it('emits an SPA entry document', () => {
    expect(html).toContain('<div id="__nuxt">')
    expect(html).toContain('<title>Pure Vite SPA</title>')
    // linked by vite, which owns the document as an html build input
    expect(html).toMatch(/<script type="module"[^>]* src="\.\/_nuxt\/[^"]+\.js">/)
  })

  it('renders the head configured in `app.head`', () => {
    expectConfiguredHead(html)
  })

  it('renders the document through renderer plugins, as a prerendered route', () => {
    expect(html.match(/<meta name="renderer-plugin"[^>]*>/g)).toEqual(['<meta name="renderer-plugin" content="prerender /">'])
    expect(html).toContain('<meta name="renderer-plugin-config" content="hello from runtime config">')
    expect(html).toMatch(/<body[^>]* data-renderer-plugin>/)
    expect(html).toContain('<!-- renderer-document --></body>')
  })

  it('renders the built-in loading template', () => {
    expect(html).toContain('id="__nuxt-loader"')
    expect(html).toContain('nuxt-spa-loading')
  })

  it('inlines public runtime config for the client', () => {
    expect(html).toContain('hello from runtime config')
    expect(html).toContain('"serverRendered":false')
  })

  it('emits fallback documents for static hosts', async () => {
    for (const file of ['200.html', '404.html']) {
      expect(await readFile(join(publicDir, file), 'utf-8')).toBe(html)
    }
  })

  it('copies the public directory', async () => {
    expect(await readFile(join(publicDir, 'static.txt'), 'utf-8')).toContain('static-asset')
  })

  it('maps the `#entry` specifier to the emitted entry chunk', () => {
    const [, entry] = html.match(/<script type="importmap">.*?"#entry":"\.\/([^"]+)"/) || []
    expect(entry).toBeTruthy()
    expect(html).toContain(`src="./${entry}"`)
  })

  it('emits every asset the document references', async () => {
    const references = [...html.matchAll(/(?:src|href)="\.\/([^"]+)"/g)].map(match => match[1]!)
    expect(references.length).toBeGreaterThan(0)
    for (const reference of references) {
      await expect(readFile(join(publicDir, reference), 'utf-8')).resolves.toBeTruthy()
    }
  })

  it('does not emit a server bundle', async () => {
    await expect(readFile(join(outputDir, 'server/index.mjs'), 'utf-8')).rejects.toThrow()
  })
})
