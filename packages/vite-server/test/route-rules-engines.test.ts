import { describe, expect, it, vi } from 'vitest'
import fc from 'fast-check'
import { defu } from 'defu'
import type { Nuxt } from '@nuxt/schema'

import { SERVER_ONLY_RULES, addRouteRulesTemplate, createRouteRulesMatcher } from '../src/route-rules'
import { routeRulesArbitrary, separatedPathArbitrary, specReadingsRouteRules } from '../../../test/route-rules-spec.ts'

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
  const nuxt = { options: { routeRules, app: { baseURL: '/' }, router: { options: { sensitive: false } } } } as unknown as Nuxt
  templates.length = 0
  addRouteRulesTemplate()
  const code = templates[0]!.getContents({ nuxt }).replace(/^import \{ defu \} from .*$/m, '').replace('export default', 'return')
  return {
    build: createRouteRulesMatcher(nuxt),
    server: new Function('defu', code)(defu) as (path: string) => Record<string, any>,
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
        expect(server(path), `server ${path}`).toEqual(withoutServerOnlyRules(expected))
      }
    }), { numRuns: 300, examples })
  })
})
