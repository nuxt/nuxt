import { describe, expect, it } from 'vitest'
import type { Nuxt } from '@nuxt/schema'

import { getRouteRulesMatching } from '../src/internal/route-rules-matching.ts'
import type { RouteRulesMatching } from '../src/internal/route-rules-matching.ts'

describe('getRouteRulesMatching', () => {
  const defaultMatching = getRouteRulesMatching(undefined)

  it('uses the default matching on a host that has not loaded the server builder', () => {
    expect(getRouteRulesMatching({ options: {} } as Nuxt)).toBe(defaultMatching)
  })

  it('uses the default matching for a server builder that supplies none', () => {
    expect(getRouteRulesMatching({ _serverBuilder: { name: 'custom', bundle: () => Promise.resolve() } } as unknown as Nuxt)).toBe(defaultMatching)
  })

  it('uses the matching a server builder supplies', () => {
    const routeRulesMatching = { ...defaultMatching } satisfies RouteRulesMatching
    expect(getRouteRulesMatching({ _serverBuilder: { name: 'custom', bundle: () => Promise.resolve(), routeRulesMatching } } as unknown as Nuxt)).toBe(routeRulesMatching)
  })
})

describe('default route rules matching', () => {
  const matching = getRouteRulesMatching(undefined)

  it('matches link targets in rou3 1.0 pattern syntax', () => {
    const matches = matching.createPatternMatcher(['/pages/:slug', '/old/*'], true)
    expect(['/pages/a', '/Old/a', '/old/a/b', '/pages/a/b'].map(matches)).toEqual([true, true, true, false])
  })

  it('resolves the rules a normalised router matches, most specific last', () => {
    const router = matching.createRouter([
      { route: '/foo/**', method: '', data: { a: 1, b: 1 } },
      { route: '/foo/bar', method: '', data: { b: 2 } },
    ], true)
    expect(matching.resolveRouteRules(router, '/Foo/bar', true)).toEqual({ a: 1, b: 2 })
    expect(matching.resolveRouteRules(router, '/Foo/bar', false)).toEqual({})
  })
})
