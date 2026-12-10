import { beforeAll, describe, test } from 'vitest'
import { createMatcherFromFind } from 'h3/rules'
import type { NitroConfig } from 'nitro/types'

import { loadRouting } from './routing-module.ts'

function createRouteRules (): NonNullable<NitroConfig['routeRules']> {
  const routeRules: NonNullable<NitroConfig['routeRules']> = {
    '/**': { headers: { 'x-frame-options': 'DENY' } },
  }
  for (let i = 0; i < 100; i++) {
    routeRules[`/docs/guide-${i}`] = { prerender: true, headers: { 'x-guide': String(i) } }
  }
  for (let i = 0; i < 60; i++) {
    routeRules[`/blog/${i}/:slug`] = { isr: 60 + i }
  }
  for (let i = 0; i < 40; i++) {
    routeRules[`/api/v${i}/**`] = { cors: true, headers: { 'cache-control': 'no-store' } }
  }
  for (let i = 0; i < 40; i++) {
    routeRules[`/store/:locale/products-${i}/:id`] = { swr: 600, headers: { 'x-shop': '1' } }
  }
  for (let i = 0; i < 30; i++) {
    routeRules[`/shop/category-${i}/**`] = { ssr: false }
  }
  for (let i = 0; i < 30; i++) {
    routeRules[`/old-${i}/**`] = { redirect: `/new-${i}/**` }
  }
  return routeRules
}

const paths = [
  '/',
  '/docs/guide-42',
  '/DOCS/Guide-42',
  '/blog/17/hello-world',
  '/api/v3/users/1',
  '/store/en/products-12/99',
  '/shop/category-5/a/b/c',
  '/old-7/some/page',
  '/missing/page',
  '/docs%2Fguide-1',
  '/blog//17/x',
  '/a/b/c/d/e/f',
]

describe('route rules', () => {
  let match: ReturnType<typeof createMatcherFromFind>

  beforeAll(async () => {
    const { findRouteRules } = await loadRouting(createRouteRules())
    match = createMatcherFromFind(findRouteRules)
  })

  test(`matchRouteRules over ${Object.keys(createRouteRules()).length} keys`, async ({ bench }) => {
    await bench(`match ${paths.length} paths`, () => {
      for (const path of paths) {
        match('GET', path)
      }
    }).run()
  })
})
