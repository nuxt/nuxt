import { describe, expect, it, vi } from 'vitest'
import fc from 'fast-check'
import type { Nuxt } from '@nuxt/schema'

import { SERVER_ONLY_RULES, addRouteRulesTemplate, createRouteRulesMatcher } from '../src/route-rules'
import { droppedMiddleware, headerRouteRulesArbitrary, middlewareRouteRulesArbitrary, middlewareRouteRulesExamples, pickClientKeys, routeRulesArbitrary, separatedPathArbitrary, specPathReadings, specReadingKeys, specReadingsRouteRules, specRouteRules, weakenedRules } from '../../../test/route-rules-spec.ts'
import { evaluateRouteRulesMatcher } from './route-rules-matcher.ts'

const { templates } = vi.hoisted(() => ({ templates: [] as Array<{ getContents: (ctx: { nuxt: Nuxt }) => string }> }))

vi.mock('@nuxt/kit', async importOriginal => ({
  ...await importOriginal<typeof import('@nuxt/kit')>(),
  tryUseNitro: () => undefined,
  addTemplate: (template: { getContents: (ctx: { nuxt: Nuxt }) => string }) => {
    templates.push(template)
    return { dst: 'route-rules.mjs' }
  },
}))

const SPEC_OPTIONS = { star: 'any' } as const

const STAR_SEGMENT_RE = /\/\*\//
const PARAM_RE = /:\w+/g

/** Whether the specification reads a key with a trailing `*` as the rest of a path, and rou3 1.0, which rejects repeated param names, accepts it. */
function isValidKey (key: string) {
  const params = key.match(PARAM_RE) || []
  return !STAR_SEGMENT_RE.test(key) && new Set(params).size === params.length
}

const withoutServerOnlyRules = (rules: Record<string, any>) => Object.fromEntries(Object.entries(rules).filter(([name]) => !SERVER_ONLY_RULES.has(name)))

function load (routeRules: Record<string, Record<string, any>>) {
  const nuxt = { options: { routeRules, app: { baseURL: '/' }, router: { options: { caseSensitive: false } } } } as unknown as Nuxt
  templates.length = 0
  addRouteRulesTemplate()
  return {
    build: createRouteRulesMatcher(nuxt),
    server: evaluateRouteRulesMatcher(templates[0]!.getContents({ nuxt })),
  }
}

describe('route rule matching engines', () => {
  it('resolve the rules of the specification for every reading of a path with separated segments in the server bundle and at build time', () => {
    const examples: Array<[Record<string, Record<string, any>>, string[]]> = [
      [{ '/a/**': { appLayout: '/a/**' }, '/:p/b': { appLayout: '/:p/b' } }, ['/a//b', '/a%2fb']],
    ]
    const routeRules = routeRulesArbitrary.filter(routeRules => Object.keys(routeRules).every(isValidKey))
    fc.assert(fc.property(routeRules, fc.array(separatedPathArbitrary, { minLength: 1, maxLength: 5 }), (routeRules, paths) => {
      const { build, server } = load(routeRules)
      for (const path of paths) {
        const expected = specReadingsRouteRules(routeRules, path, SPEC_OPTIONS)
        expect(build(path), `build ${path}`).toEqual(expected)
        const readingKeys = specReadingKeys(routeRules, path, SPEC_OPTIONS)
        const expectedServer = withoutServerOnlyRules(expected)
        if (readingKeys.some(keys => keys.join() !== readingKeys[0]!.join()) && specPathReadings(path).some(reading => specRouteRules(routeRules, reading, SPEC_OPTIONS).ssr === false)) {
          expectedServer.ssr = false
        }
        expect(server(path), `server ${path}`).toEqual(expectedServer)
      }
    }), { numRuns: 300, examples })
  })

  it('keep every named app middleware that the rules of any one reading of a path enable at build time', () => {
    const routeRules = middlewareRouteRulesArbitrary.filter(routeRules => Object.keys(routeRules).every(isValidKey))
    fc.assert(fc.property(routeRules, fc.array(separatedPathArbitrary, { minLength: 1, maxLength: 5 }), (routeRules, paths) => {
      const { build } = load(routeRules)
      for (const path of paths) {
        expect(droppedMiddleware(routeRules, path, build(path), SPEC_OPTIONS), path).toEqual([])
        expect(pickClientKeys(build(path)), path).toEqual(pickClientKeys(specReadingsRouteRules(routeRules, path, SPEC_OPTIONS)))
      }
    }), { numRuns: 300, examples: middlewareRouteRulesExamples })
  })

  it('resolve rules for a path with separated segments in the server bundle that are no weaker than those of any of its readings', () => {
    const examples: Array<[Record<string, Record<string, any>>, string[]]> = [
      [{ '/a/**': { ssr: false, headers: { 'cache-control': 'private, no-store' } }, '/a/:p': { ssr: true, headers: { 'cache-control': 'public, max-age=60' } } }, ['/a//b']],
    ]
    const routeRules = headerRouteRulesArbitrary.filter(routeRules => Object.keys(routeRules).every(isValidKey))
    fc.assert(fc.property(routeRules, fc.array(separatedPathArbitrary, { minLength: 1, maxLength: 5 }), (routeRules, paths) => {
      const { server } = load(routeRules)
      for (const path of paths) {
        for (const reading of specPathReadings(path)) {
          const expected = withoutServerOnlyRules(specRouteRules(routeRules, reading, SPEC_OPTIONS))
          expect(weakenedRules(expected, server(path)), `${reading} as ${path}`).toEqual([])
        }
      }
    }), { numRuns: 300, examples })
  })
})
