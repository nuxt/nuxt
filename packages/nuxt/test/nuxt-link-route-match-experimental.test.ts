import { describe, expect, it, vi } from 'vitest'
import type { RouteLocationGeneric } from 'vue-router'
import { MatcherPatternPathDynamic, MatcherPatternPathStatic } from 'vue-router/experimental'
import type { MatcherPatternPath } from 'vue-router/experimental'

import { mayMatchCurrentRoute } from '../src/app/components/route-match'

vi.mock('#build/nuxt.config.mjs', () => ({ experimentalRouter: true }))

function currentRoute (...records: Array<{ path: MatcherPatternPath, aliasOf?: { path: MatcherPatternPath } }>): RouteLocationGeneric {
  return { matched: records } as unknown as RouteLocationGeneric
}

const users = new MatcherPatternPathStatic('/users')
const user = new MatcherPatternPathDynamic(/^\/users\/([^/]+)$/i, { id: [] }, ['users', 1], false)

describe('mayMatchCurrentRoute with the experimental router', () => {
  it('matches a path any matched record matches', () => {
    const route = currentRoute({ path: users }, { path: user })
    expect(mayMatchCurrentRoute(route, '/users')).toBe(true)
    expect(mayMatchCurrentRoute(route, '/users/42')).toBe(true)
    expect(mayMatchCurrentRoute(route, '/users/42/')).toBe(false)
    expect(mayMatchCurrentRoute(route, '/about')).toBe(false)
  })

  it('matches the path of the original record of an alias', () => {
    const route = currentRoute({ path: new MatcherPatternPathStatic('/a-propos'), aliasOf: { path: new MatcherPatternPathStatic('/about') } })
    expect(mayMatchCurrentRoute(route, '/about')).toBe(true)
    expect(mayMatchCurrentRoute(route, '/a-propos')).toBe(true)
  })

  it('does not rule out a path that is not ASCII', () => {
    expect(mayMatchCurrentRoute(currentRoute({ path: users }), '/café')).toBe(true)
  })
})
