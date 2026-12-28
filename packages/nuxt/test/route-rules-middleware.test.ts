import { describe, expect, it, vi } from 'vitest'
import { createMemoryHistory, createRouter } from 'vue-router'

import routeRulesMiddleware from '../src/app/middleware/route-rules.ts'

const redirects: Record<string, string> = {
  '/old': '/new',
  '/with-query': '/new?a=1',
  '/with-hash': '/new#part',
}

vi.mock('#build/route-rules.mjs', () => ({ hasRedirects: true }))
vi.mock('../src/app/nuxt.ts', () => ({ useNuxtApp: vi.fn() }))
vi.mock('../src/app/composables/router.ts', () => ({ defineNuxtRouteMiddleware: (middleware: unknown) => middleware, navigateTo: vi.fn() }))
vi.mock('../src/app/composables/manifest.ts', () => ({ getRouteRules: ({ path }: { path: string }) => ({ redirect: redirects[path] }) }))

describe('client-side `redirect` route rules', () => {
  it.each([
    ['/old', '/new'],
    ['/old#hello', '/new#hello'],
    ['/old?foo=bar', '/new?foo=bar'],
    ['/old?foo=bar#hello', '/new?foo=bar#hello'],
    ['/old?foo=a&foo=b', '/new?foo=a&foo=b'],
    ['/old?foo&foo=&bar=a+b', '/new?foo&foo=&bar=a+b'],
    ['/old#a?b', '/new#a?b'],
    ['/with-query?foo=bar', '/new?a=1&foo=bar'],
    ['/with-query?a=2', '/new?a=1&a=2'],
    ['/with-hash?foo=bar', '/new?foo=bar#part'],
  ])('redirects %s to %s', async (from, to) => {
    const router = createRouter({
      history: createMemoryHistory(),
      routes: [{ path: '/:path(.*)*', component: {} }],
    })
    router.beforeEach(routeRulesMiddleware)
    await router.push(from)
    expect(router.currentRoute.value.fullPath).toBe(to)
  })
})
