import fc from 'fast-check'
import { describe, expect, it, vi } from 'vitest'
import { addRoute, createRouter as createRou3Router } from 'rou3'
import { compileRouterToString } from 'rou3/compiler'
import { createMemoryHistory, createRouter } from 'vue-router'
import { defineComponent, h } from 'vue'
import { HTTPError } from 'nitro/h3'
import type { H3Event } from 'nitro/h3'
import type { NuxtPage } from 'nuxt/schema'

import { collectRou3PagePatterns } from '../../src/pages/route-patterns.ts'
import { normalizeRouteRulePath } from '../../src/core/utils/route-rules.ts'
import { foldRouteCase } from '../../src/core/utils/index.ts'
import { throwIfUnmatchedPagePath } from '../../src/runtime/server/renderer/early-404.ts'
import { renderErrorResponse } from '../../src/runtime/server/renderer/error-page.ts'
import type { NuxtRendererOptions, RendererRouteRules } from '../../src/runtime/server/renderer/runtime.ts'

const options = {
  createError: init => new HTTPError(init),
  createResponse: (body, init) => new Response(body, init),
} as Pick<NuxtRendererOptions, 'createError' | 'createResponse'> as NuxtRendererOptions

const knownMatcher = (_method: string, path: string) => path === '/known' ? 1 : undefined
let matcher: (method: string, path: string) => unknown = knownMatcher
const payloads = vi.hoisted(() => ({ json: true }))

vi.mock('nuxt/internal/renderer-config', () => ({
  NUXT_NO_SSR: false,
  NUXT_PAYLOAD_EXTRACTION: false,
  NUXT_RUNTIME_PAYLOAD_EXTRACTION: false,
  NUXT_PRERENDER_ERROR_PAGES: false,
  PARSE_ERROR_DATA: false,
  get NUXT_PAGE_MATCHER () {
    return matcher
  },
  get NUXT_JSON_PAYLOADS () {
    return payloads.json
  },
}))

function event (path: string, method = 'GET', headers?: HeadersInit) {
  return {
    url: new URL(path, 'http://localhost'),
    req: { method },
    res: { headers: new Headers(headers) },
    context: {},
  } as unknown as H3Event
}

function errorFor (path: string, cache?: RendererRouteRules['cache'], target = event(path)) {
  try {
    throwIfUnmatchedPagePath(options, target, cache)
  } catch (error) {
    return error as HTTPError<{ path: string }>
  }
  return undefined
}

describe('throwIfUnmatchedPagePath', () => {
  it('lets paths that could match a page through', () => {
    expect(errorFor('/known')).toBeUndefined()
    expect(errorFor('/known/')).toBeUndefined()
    expect(errorFor('/known///')).toBeUndefined()
    expect(errorFor('/known/_payload.json')).toBeUndefined()
  })

  it('matches a `_payload.js` request against its page route without JSON payloads', async () => {
    payloads.json = false
    vi.resetModules()
    try {
      const { throwIfUnmatchedPagePath } = await import('../../src/runtime/server/renderer/early-404.ts')
      const check = (path: string) => () => throwIfUnmatchedPagePath(options, event(path), {})
      expect(check('/known/_payload.js')).not.toThrow()
      expect(check('/known/_payload.json')).toThrow()
    } finally {
      payloads.json = true
      vi.resetModules()
    }
  })

  it('handles long runs of slashes', () => {
    expect(errorFor(`/known${'/'.repeat(200_000)}`)).toBeUndefined()
    expect(errorFor(`/known${'/'.repeat(200_000)}x`)?.status).toBe(404)
  })

  it('throws a 404 carrying the request path', () => {
    const error = errorFor('/wp-login.php?redirect=1')

    expect(error?.status).toBe(404)
    expect(error?.data?.path).toBe('/wp-login.php?redirect=1')
  })
})

describe('early 404 error response cache-control', () => {
  interface EarlyRequest {
    method?: string
    cache?: RendererRouteRules['cache']
    headers?: HeadersInit
    render?: (target: H3Event) => { body: string, headers: Record<string, string> }
  }

  const errorPage = (target: H3Event) => ({ body: '<html></html>', headers: Object.fromEntries(target.res.headers.entries()) })

  async function cacheControlFor ({ method, cache = { maxAge: 60 }, headers, render = errorPage }: EarlyRequest = {}) {
    const target = event('/unknown', method, headers)
    const error = errorFor('/unknown', cache, target)
    const response = await renderErrorResponse(options, target, error, () => Promise.resolve(render(target)))
    expect(response.status).toBe(404)
    return response.headers.get('cache-control')
  }

  it('is the cache rule maxAge on GET and HEAD misses only', async () => {
    expect(await cacheControlFor()).toBe('public, max-age=60')
    expect(await cacheControlFor({ method: 'HEAD' })).toBe('public, max-age=60')
    expect(await cacheControlFor({ method: 'POST' })).toBeNull()
    expect(await cacheControlFor({ cache: { maxAge: 0 } })).toBeNull()
    expect(await cacheControlFor({ cache: false })).toBeNull()
  })

  it('is the one server middleware set', async () => {
    expect(await cacheControlFor({ headers: { 'cache-control': 'private, no-store' } })).toBe('private, no-store')
  })

  it('is the one the error page sets', async () => {
    expect(await cacheControlFor({
      render: (target) => {
        target.res.headers.set('cache-control', 'private, no-store')
        return errorPage(target)
      },
    })).toBe('private, no-store')
  })

  it('is the one server middleware set when the static error page is sent', async () => {
    expect(await cacheControlFor({
      headers: { 'cache-control': 'private, no-store' },
      render: () => { throw new Error('error page failed') },
    })).toBe('private, no-store')
  })

  it.each([
    { maxAge: 60, varies: ['x-tenant'] },
    { maxAge: 60, allowCookies: ['locale'] },
    { maxAge: 60, allowAuthorization: true },
    { maxAge: 60, sendCacheControl: false },
  ])('is not set under a cache rule that varies by request or sends none: %o', async (cache) => {
    expect(await cacheControlFor({ cache })).toBeNull()
  })
})

const Stub = defineComponent({ render: () => h('div') })

const pathSegment = fc.constantFrom(
  'about', 'Products', 'deep', '测试', 'a.b', 'café', 'CAFÉ', '100% legit', 'a+b', '%2Fa', 'İstanbul', 'ςίγμα', 'Σίγμα', 'ᲂкно',
  ':id()', ':id?', ':slug(.*)*', ':id(\\d+)', ':a()-:b()',
)

const page: fc.Arbitrary<NuxtPage> = fc.letrec<{ page: NuxtPage }>(tie => ({
  page: fc.record({
    path: fc.array(pathSegment, { minLength: 1, maxLength: 3 }).map(segments => '/' + segments.join('/')),
    alias: fc.oneof(
      { weight: 3, arbitrary: fc.constant(undefined) },
      { weight: 1, arbitrary: fc.array(pathSegment.map(segment => '/' + segment), { minLength: 1, maxLength: 2 }) },
    ),
    children: fc.oneof(
      { weight: 3, arbitrary: fc.constant(undefined) },
      { weight: 1, arbitrary: fc.array(tie('page').map(child => ({ ...child, path: child.path.slice(1) })), { maxLength: 2 }) },
    ),
  }),
})).page

function toVueRouterRoutes (pages: NuxtPage[]) {
  return pages.map((page) => {
    const route: Record<string, unknown> = { path: page.path, component: Stub }
    if (page.alias) { route.alias = page.alias }
    if (page.children) { route.children = toVueRouterRoutes(page.children) }
    return route
  })
}

function fullPaths (pages: NuxtPage[], prefix = ''): string[] {
  return pages.flatMap((page) => {
    const path = page.path.startsWith('/') ? page.path : `${prefix}/${page.path}`
    const aliases = (Array.isArray(page.alias) ? page.alias : page.alias ? [page.alias] : [])
      .map(alias => alias.startsWith('/') ? alias : `${prefix}/${alias}`)
    return [path, ...aliases, ...(page.children ? fullPaths(page.children, path) : [])]
  })
}

function candidateUrls (fullPath: string): string[] {
  const filled = fullPath
    .replace(/:\w+\(\.\*\)\*/g, 'a/b')
    .replace(/:\w+\(\\d\+\)/g, '42')
    .replace(/:\w+\?/g, 'x')
    .replace(/:\w+\(\)/g, 'x')
  const withoutOptionalParams = fullPath
    .replace(/\/:\w+\?/g, '')
    .replace(/:\w+\(\.\*\)\*/g, '')
    .replace(/:\w+\(\\d\+\)/g, '7')
    .replace(/:\w+\(\)/g, 'Y') || '/'
  return [...new Set([
    filled,
    withoutOptionalParams,
    filled.toUpperCase(),
    filled.toLowerCase(),
    encodeURI(filled),
    filled + '/',
    filled + '/_payload.json',
  ])].filter(url => url.startsWith('/') && !url.includes('//'))
}

function compileMatcher (patterns: string[]) {
  const router = createRou3Router()
  for (const pattern of new Set(patterns.map(pattern => normalizeRouteRulePath(pattern, true)))) {
    addRoute(router, '', pattern, 1)
  }
  const match = new Function(`${compileRouterToString(router, 'NUXT_PAGE_MATCHER')}\nreturn NUXT_PAGE_MATCHER`)() as (method: string, path: string) => unknown
  return (method: string, path: string) => match(method, foldRouteCase(path))
}

describe('early 404 matching', () => {
  it('should let through every URL a page route can match', () => {
    try {
      fc.assert(fc.property(fc.array(page, { minLength: 1, maxLength: 3 }), (pages) => {
        const patterns = collectRou3PagePatterns(pages)
        fc.pre(patterns !== undefined)
        matcher = compileMatcher(patterns!)

        const router = createRouter({ history: createMemoryHistory(), routes: toVueRouterRoutes(pages) as never })
        for (const fullPath of fullPaths(pages)) {
          for (const url of candidateUrls(fullPath)) {
            if (!router.resolve(url).matched.length) { continue }
            expect(errorFor(url), `${url} (patterns: ${patterns!.join(', ')})`).toBeUndefined()
          }
        }
      }), { numRuns: 500 })
    } finally {
      matcher = knownMatcher
    }
  })
})
