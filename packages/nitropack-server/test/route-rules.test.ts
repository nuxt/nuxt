import { describe, expect, it } from 'vitest'
import { unifyDynamicRouteRuleSegments } from '../src/route-rules.ts'

function unify (routeRules: Record<string, Record<string, any>>, fold = true) {
  unifyDynamicRouteRuleSegments(routeRules, fold)
  return routeRules
}

describe('unifyDynamicRouteRuleSegments', () => {
  it('gives sibling dynamic segments a single name', () => {
    expect(unify({
      '/:slug/about': { swr: 60 },
      '/:locale/:slug/about': { swr: 60 },
    })).toStrictEqual({
      '/:slug/about': { swr: 60 },
      '/:slug/:slug_/about': { swr: 60 },
    })
  })

  it('leaves keys untouched when no siblings clash', () => {
    const routeRules = {
      '/:slug/about': { swr: 60 },
      '/docs/:slug': { swr: 60 },
      '/docs/:slug/edit': { swr: 60 },
      '/**': { ssr: false },
    }
    expect(unify({ ...routeRules })).toStrictEqual(routeRules)
  })

  it('unifies unnamed segments and nested siblings', () => {
    expect(unify({
      '/*/about': { swr: 60 },
      '/:locale/about': { swr: 60 },
      '/team/:id/edit': { swr: 60 },
      '/team/:slug/view': { swr: 60 },
    })).toStrictEqual({
      '/:_1/about': { swr: 60 },
      '/team/:id/edit': { swr: 60 },
      '/team/:id/view': { swr: 60 },
    })
  })

  it('leaves segments with a pattern or modifier alone', () => {
    const routeRules = {
      '/:id(\\d+)/about': { swr: 60 },
      '/:slug?/about': { swr: 60 },
      '/:locale/about': { isr: true },
    }
    expect(unify({ ...routeRules })).toStrictEqual(routeRules)
  })

  it('skips a rename that would duplicate a constrained or optional placeholder name', () => {
    const routeRules = {
      '/:a/x': { swr: 60 },
      '/:b/:a(\\d+)/y': { swr: 60 },
      '/:c/:a?/z': { swr: 60 },
    }
    expect(unify({ ...routeRules })).toStrictEqual(routeRules)
  })

  it('follows renames into redirect and proxy targets', () => {
    expect(unify({
      '/:slug/about': { swr: 60 },
      '/:locale/moved': { redirect: { to: '/new/:locale', statusCode: 301 } },
      '/:tenant/api': { proxy: { to: 'https://example.com/:tenant' } },
    })).toStrictEqual({
      '/:slug/about': { swr: 60 },
      '/:slug/moved': { redirect: { to: '/new/:slug', statusCode: 301 } },
      '/:slug/api': { proxy: { to: 'https://example.com/:slug' } },
    })
  })

  it('holds the rules of keys that match the same paths under the last of them, in the order of the keys', () => {
    const routeRules = {
      '/A/:slug/x': { ssr: false, isr: true },
      '/a/:id/x': { ssr: true, swr: 60 },
      '/A/:name/x': { ssr: false },
    }
    const unified = { ...routeRules }
    const keys = unifyDynamicRouteRuleSegments(unified, true)
    expect([...new Set(keys.values())]).toEqual(['/A/:slug/x'])
    expect(unified).toStrictEqual({
      '/A/:slug/x': { ssr: false, isr: true, swr: 60 },
      '/a/:id/x': { ssr: true, swr: 60 },
    })
  })

  it('leaves the rules of keys the server does not match out of those of other spellings', () => {
    const routeRules: Record<string, Record<string, any>> = {
      '/A/:slug/x': { ssr: false },
      '/a/:id/x': { isr: true },
      '/A/:name/x': { ssr: true },
    }
    const keys = unifyDynamicRouteRuleSegments(routeRules, true, new Set(['/A/:name/x']))
    expect(keys.get('/A/:slug/x')).toBe('/a/:id/x')
    expect(keys.get('/a/:id/x')).toBe('/a/:id/x')
    expect(routeRules['/a/:id/x']).toStrictEqual({ ssr: false, isr: true })
  })

  it('keeps the rules of keys that differ in letter case apart when matching is case-sensitive', () => {
    expect(unify({
      '/:slug/a': { ssr: false },
      '/:id/A': { ssr: true },
      '/:name/a': { isr: true },
    }, false)).toStrictEqual({
      '/:slug/a': { ssr: false, isr: true },
      '/:slug/A': { ssr: true },
    })
  })
})
