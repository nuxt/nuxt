import { createHash } from 'node:crypto'
import { readFile } from 'node:fs/promises'
import { join } from 'pathe'
import { glob } from 'tinyglobby'
import { beforeAll, describe, expect, it } from 'vitest'
import { fetch, useTestContext } from '@nuxt/test-utils/e2e'

import { builder, isDev, isNitropack, runsOnceInMatrix, runsOncePerBuildInMatrix, serverBuilderConfig } from './matrix'
import { buildInProcess, fixturePath, setupFixture } from './utils'

const rootDir = fixturePath('csp')

const SCRIPT_TAG_RE = /<script([^>]*)>(window\.__serverHead(?:Module)?Runs [^<]*)<\/script>/g

function expectAllowedScripts (html: string, policy: string | null | undefined) {
  const tags = [...html.matchAll(SCRIPT_TAG_RE)]
  expect(tags.map(([, attrs]) => attrs!.replace(/ nonce="[^"]+"/, '').trim())).toEqual(['', 'type="module"'])
  for (const [, attrs, content] of tags) {
    const nonce = attrs!.match(/nonce="([^"]+)"/)?.[1]
    expect(policy).toContain(nonce ? `'nonce-${nonce}'` : `'sha256-${createHash('sha256').update(content!).digest('base64')}'`)
  }
}

function expectLinkedFiles (html: string) {
  expect(html).toMatch(/<script [^>]*src="\/server-head\.js"/)
  expect(html).toMatch(/<link [^>]*href="\/server-head\.css"/)
  expect(html).toMatch(/<meta [^>]*content="\/server-head\.png"/)
  expect(html).not.toContain('vite-ignore')
}

function metaPolicy (html: string) {
  return html.match(/<meta http-equiv="Content-Security-Policy" content="([^"]+)">/)?.[1]
}

async function clientFilesWithTags (publicDir: string) {
  const files = await glob('_nuxt/**/*.{js,mjs,json,css}', { cwd: publicDir, absolute: true })
  expect(files.length).toBeGreaterThan(0)
  const sources = await Promise.all(files.map(async file => [file, await readFile(file, 'utf-8')] as const))
  return sources.filter(([, source]) => source.includes('__serverHead')).map(([file]) => file)
}

await setupFixture('csp', runsOncePerBuildInMatrix, { nuxtConfig: { ...serverBuilderConfig, builder } })

describe.skipIf(!runsOncePerBuildInMatrix)('head tags added by a module with `mode: \'server\'`', () => {
  it.each(['/', '/spa'])('are rendered once into %s and allowed by its policy', async (path) => {
    const res = await fetch(path, { headers: { accept: 'text/html' } })
    const html = await res.text()
    expectAllowedScripts(html, res.headers.get('content-security-policy'))
    expectLinkedFiles(html)
  })

  it.skipIf(isDev)('are allowed by the policy of a cached route', async () => {
    const res = await fetch('/cached', { headers: { accept: 'text/html' } })
    expect(res.headers.get('content-security-policy')).not.toContain('nonce-')
    expectAllowedScripts(await res.text(), res.headers.get('content-security-policy'))
  })

  it.skipIf(isDev)('are allowed by the policy of a prerendered route', async () => {
    const html = await (await fetch('/static', { headers: { accept: 'text/html' } })).text()
    expectAllowedScripts(html, metaPolicy(html))
  })

  it.skipIf(isDev)('are in no file of the client build', async () => {
    const outputDir = useTestContext().nuxt!.options.nitro.output!.dir!
    expect(await clientFilesWithTags(join(outputDir, 'public'))).toEqual([])
  })
})

describe.skipIf(!runsOnceInMatrix || isNitropack)('head tags added with `mode: \'server\'` on `@nuxt/vite-server`', () => {
  const cacheDir = join(rootDir, 'node_modules/.cache/nuxt')

  describe('with ssr', () => {
    const outputDir = join(cacheDir, '.output-server-head-ssr')
    let render: (path: string) => Promise<Response>

    beforeAll(async () => {
      await buildInProcess(rootDir, {
        buildDir: join(cacheDir, '.nuxt-server-head-ssr'),
        nitro: { output: { dir: outputDir } },
        server: { builder: 'vite' },
      })
      const server = await import(join(outputDir, 'server/index.mjs')) as { default: { fetch: (request: Request) => Promise<Response> } }
      render = path => server.default.fetch(new Request(new URL(path, 'http://localhost'), { headers: { accept: 'text/html' } }))
    }, 240 * 1000)

    it.each(['/', '/spa'])('are rendered once into %s and allowed by its policy', async (path) => {
      const res = await render(path)
      const html = await res.text()
      expectAllowedScripts(html, res.headers.get('content-security-policy'))
      expectLinkedFiles(html)
    })

    it('are in no file of the client build', async () => {
      expect(await clientFilesWithTags(join(outputDir, 'public'))).toEqual([])
    })
  })

  describe('with a static client-only build', () => {
    const outputDir = join(cacheDir, '.output-server-head-spa')

    beforeAll(async () => {
      await buildInProcess(rootDir, {
        ssr: false,
        buildDir: join(cacheDir, '.nuxt-server-head-spa'),
        nitro: { output: { dir: outputDir } },
        server: { builder: 'vite' },
      })
    }, 240 * 1000)

    it('are rendered once into the document and allowed by its policy', async () => {
      const html = await readFile(join(outputDir, 'public/index.html'), 'utf-8')
      expectAllowedScripts(html, metaPolicy(html))
      expectLinkedFiles(html)
    })

    it('are in no file of the client build', async () => {
      expect(await clientFilesWithTags(join(outputDir, 'public'))).toEqual([])
    })
  })
})
