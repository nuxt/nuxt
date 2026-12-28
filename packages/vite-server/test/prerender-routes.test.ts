import { existsSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'pathe'
import { describe, expect, it, onTestFinished } from 'vitest'
import type { Nuxt, NuxtPage } from '@nuxt/schema'

import { withDiagnosticsAsync } from '../../../test/capture-console.ts'
import { prerenderRoutes } from '../src/prerender.ts'

function createProject () {
  const dir = mkdtempSync(join(tmpdir(), 'vite-server-prerender-'))
  onTestFinished(() => rmSync(dir, { recursive: true, force: true }))
  const handler = join(dir, 'handler.mjs')
  writeFileSync(handler, `export const fetch = request => new URL(request.url).pathname === '/broken'
  ? new Response('', { status: 500, statusText: 'boom' })
  : new Response('<html></html>', { headers: { 'content-type': 'text/html' } })
`)
  return { handler, publicDir: join(dir, 'public') }
}

interface CreateNuxtOptions {
  nitroPrerender?: Record<string, unknown>
  prerender?: Record<string, unknown>
  routeRules?: Record<string, Record<string, unknown>>
  pages?: NuxtPage[]
  prerenderErrorPages?: boolean | number[]
}

function createNuxt (options: CreateNuxtOptions = {}) {
  return {
    apps: options.pages ? { default: { pages: options.pages } } : {},
    callHook: () => Promise.resolve(),
    options: {
      app: { baseURL: '/' },
      experimental: { prerenderErrorPages: options.prerenderErrorPages ?? false },
      nitro: { prerender: options.nitroPrerender ?? {} },
      prerender: options.prerender ?? {},
      router: { options: {} },
      routeRules: options.routeRules ?? {},
    },
  } as unknown as Nuxt
}

describe('prerenderRoutes', () => {
  it('throws a diagnostic naming the routes that failed to prerender', async () => {
    await withDiagnosticsAsync(() => expect(prerenderRoutes(createNuxt({ prerender: { routes: ['/broken'], crawlLinks: false } }), createProject())).rejects.toMatchObject({
      code: 'NUXT_B1024',
      message: '1 route failed to prerender: `/broken` (500).',
    }), 'NUXT_B1024')
  })

  it('finishes when failOnError is disabled', async () => {
    const routes = await prerenderRoutes(createNuxt({
      nitroPrerender: { failOnError: false },
      prerender: { routes: ['/broken'], crawlLinks: false },
    }), createProject())
    expect(routes.sort()).toEqual(['/200.html', '/404.html'])
  })

  it('seeds `/` by default for an app without pages', async () => {
    const project = createProject()
    const routes = await prerenderRoutes(createNuxt(), project)
    expect(routes.sort()).toEqual(['/', '/200.html', '/404.html'])
    expect(existsSync(join(project.publicDir, 'index.html'))).toBe(true)
  })

  it('seeds `/` for an app without pages even when prerenderErrorPages is enabled', async () => {
    const routes = await prerenderRoutes(createNuxt({ prerenderErrorPages: [404, 500] }), createProject())
    expect(routes.sort()).toEqual(['/', '/200.html', '/404.html', '/500.html'])
  })

  it('does not seed `/` when crawlLinks is disabled', async () => {
    const project = createProject()
    const routes = await prerenderRoutes(createNuxt({ prerender: { crawlLinks: false } }), project)
    expect(routes.sort()).toEqual(['/200.html', '/404.html'])
    expect(existsSync(join(project.publicDir, 'index.html'))).toBe(false)
  })

  it('does not seed `/` when explicit prerender routes are configured', async () => {
    const routes = await prerenderRoutes(createNuxt({ prerender: { routes: ['/about'] } }), createProject())
    expect(routes.sort()).toEqual(['/200.html', '/404.html', '/about'])
  })

  it('does not seed `/` when prerender route rules are configured', async () => {
    const routes = await prerenderRoutes(createNuxt({ routeRules: { '/about': { prerender: true } } }), createProject())
    expect(routes.sort()).toEqual(['/200.html', '/404.html', '/about'])
  })

  it('seeds `/` when all page routes are dynamic', async () => {
    const routes = await prerenderRoutes(createNuxt({
      pages: [{ path: '/:slug', file: 'pages/[slug].vue' }],
    }), createProject())
    expect(routes.sort()).toEqual(['/', '/200.html', '/404.html'])
  })

  it('does not seed `/` when static page routes exist without a root page', async () => {
    const routes = await prerenderRoutes(createNuxt({
      pages: [{ path: '/about', file: 'pages/about.vue' }],
    }), createProject())
    expect(routes.sort()).toEqual(['/200.html', '/404.html', '/about'])
  })
})
