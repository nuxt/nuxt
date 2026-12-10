import { describe, expect, it } from 'vitest'
import type { Nuxt } from '@nuxt/schema'
import type { Nitro } from 'nitropack/types'

import { getRouteRulesModule, unifyDynamicRouteRuleSegments } from '../src/route-rules.ts'

function unify (routeRules: Record<string, Record<string, any>>) {
  unifyDynamicRouteRuleSegments(routeRules)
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
})

describe('getRouteRulesModule', () => {
  it('matches the server runtime against the keys of the runtime config', () => {
    const nuxt = { options: { router: { options: { sensitive: false } } } } as unknown as Nuxt
    const nitro = { options: {
      routeRules: { '/S/:id/x': { ssr: false }, '/s/*': { ssr: false } },
      runtimeConfig: { nitro: { routeRules: { '/S/:_2/x': { ssr: false }, '/s/:_2': { ssr: false } } } },
    } } as unknown as Nitro
    const code = getRouteRulesModule(nuxt, nitro).replace(/^export .*$/gm, '')
    const matchRouteRuleKeys = new Function(`${code}\nreturn matchRouteRuleKeys`)() as (path: string) => string[]
    expect(matchRouteRuleKeys('/s/a/x')).toEqual(['/S/:_2/x'])
    expect(matchRouteRuleKeys('/s/a')).toEqual(['/s/:_2'])
    expect(matchRouteRuleKeys('/s')).toEqual([])
  })
})
