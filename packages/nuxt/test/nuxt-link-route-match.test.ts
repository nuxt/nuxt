import { describe, expect, it } from 'vitest'
import { type EXPERIMENTAL_RouteLocationNormalized, type MatcherPatternPath, MatcherPatternPathDynamic, MatcherPatternPathStatic, PARAM_PARSER_INT } from 'vue-router/experimental'

import { isPlainAbsolutePath, mayMatchCurrentRoute } from '../src/app/components/route-match'

describe('isPlainAbsolutePath', () => {
  it.each([
    ['/', true],
    ['/a/b', true],
    ['/a/b/', true],
    ['a/b', false],
    ['/a?x=1', false],
    ['/a#top', false],
    ['/a%20b', false],
    // the router encodes these
    ['/a b', false],
    ['/a"b', false],
    ['/café', false],
  ])('%s -> %s', (path, expected) => {
    expect(isPlainAbsolutePath(path)).toBe(expected)
  })
})

type Record = { path: MatcherPatternPath, aliasOf?: Record }

function currentRoute (...records: Record[]): EXPERIMENTAL_RouteLocationNormalized {
  return { matched: records } as unknown as EXPERIMENTAL_RouteLocationNormalized
}

const asRoutes = (records: Record[]) => records as unknown as Parameters<typeof mayMatchCurrentRoute>[2]

const users = new MatcherPatternPathStatic('/users')
const user = new MatcherPatternPathDynamic(/^\/users\/([^/]+)$/i, { id: [] }, ['users', 1], false)

describe('mayMatchCurrentRoute', () => {
  it('does not match a path that a param parser of the current route rejects', () => {
    const numericUser = new MatcherPatternPathDynamic(/^\/users\/([^/]+)$/i, { id: [PARAM_PARSER_INT] }, ['users', 1], false)
    const routes = asRoutes([{ path: numericUser }])
    expect(mayMatchCurrentRoute(currentRoute({ path: numericUser }), '/users/new', routes)).toBe(false)
    expect(mayMatchCurrentRoute(currentRoute({ path: numericUser }), '/users/42', routes)).toBe(true)
  })

  it('matches a path any matched record matches', () => {
    const routes = asRoutes([{ path: users }, { path: user }])
    const route = currentRoute({ path: users }, { path: user })
    expect(mayMatchCurrentRoute(route, '/users', routes)).toBe(true)
    expect(mayMatchCurrentRoute(route, '/users/42', routes)).toBe(true)
    expect(mayMatchCurrentRoute(route, '/users/42/', routes)).toBe(false)
    expect(mayMatchCurrentRoute(route, '/about', routes)).toBe(false)
  })

  it('does not rule out any path when a route is an alias', () => {
    const about = { path: new MatcherPatternPathStatic('/about') }
    const routes = asRoutes([about, { path: new MatcherPatternPathStatic('/a-propos'), aliasOf: about }])
    // the alias resolves to its own record, which `matched` of the original does not list
    expect(mayMatchCurrentRoute(currentRoute(about), '/a-propos', routes)).toBe(true)
    expect(mayMatchCurrentRoute(currentRoute(about), '/contact', routes)).toBe(true)
  })
})
