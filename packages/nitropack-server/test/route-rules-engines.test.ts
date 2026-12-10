import { beforeEach, describe, expect, it, vi } from 'vitest'
import fc from 'fast-check'
import { defu } from 'defu'
import type { Nuxt } from '@nuxt/schema'

import '../../nuxt/src/core/app.ts'
import { routeRulesTemplate } from '../../nuxt/src/core/templates.ts'
import { unifyDynamicRouteRuleSegments } from '../src/route-rules.ts'
import { routeRulesMatching } from '../src/route-rules-matching.ts'
import { createNormalizedRouteRulesRouter, resolveRouteRules } from '../src/route-rules-utils.ts'
import { equivalentPathSpellingArbitrary, headerRouteRulesArbitrary, isSpecPayloadRequest, pathArbitrary, pathSpellingArbitrary, payloadPathVariants, pickClientKeys, routeRulesArbitrary, routeRulesExamples, specRequestRouteRules, specRouteRules, weakenedRules } from '../../../test/route-rules-spec.ts'

const CACHE_RULE_NAMES = ['cache', 'swr', 'isr']

const state = vi.hoisted(() => ({
  fold: true,
  routeRules: {} as Record<string, Record<string, any>>,
  runtimeRouteRules: {} as Record<string, Record<string, any>>,
}))

vi.mock('nitropack/runtime', () => ({
  useRuntimeConfig: () => ({ app: { baseURL: '/' }, nitro: { routeRules: state.runtimeRouteRules } }),
}))
vi.mock('#internal/nuxt/runtime-config-schema', () => ({ buildTimeValues: {} }))
vi.mock('nuxt/internal/renderer-config', async importOriginal => ({
  ...await importOriginal<Record<string, unknown>>(),
  NUXT_RUNTIME_PAYLOAD_EXTRACTION: true,
}))
vi.mock('#internal/nuxt/route-rules.mjs', async () => {
  const { genServerRouteRulesCode } = await import('../src/route-rules-matching.ts')
  let compiled: { routeRules: unknown, fold: boolean, runtime: any } | undefined
  const runtime = () => {
    if (compiled?.routeRules !== state.routeRules || compiled.fold !== state.fold) {
      const code = `${genServerRouteRulesCode(state.routeRules, state.fold)}\nreturn { normalizePath, normalizeHandlerPath, matchAllRouteRules, matchRouteRuleKeys, matchPayloadRouteRuleKeys }`
      compiled = { routeRules: state.routeRules, fold: state.fold, runtime: new Function(code)() }
    }
    return compiled.runtime
  }
  return {
    normalizeRouteRulePath: (path: string) => runtime().normalizePath(path),
    normalizeRouteRuleHandlerPath: (path: string) => runtime().normalizeHandlerPath(path),
    matchAllRouteRules: (match: (path: string) => unknown[], path: string) => runtime().matchAllRouteRules(match, path),
    matchRouteRuleKeys: (path: string) => runtime().matchRouteRuleKeys(path),
    matchPayloadRouteRuleKeys: (path: string) => runtime().matchPayloadRouteRuleKeys(path),
  }
})

function buildRouteRules (routeRules: Record<string, Record<string, any>>, path: string) {
  const routes = Object.entries(routeRules).map(([route, data]) => ({ route, method: '', data }))
  return resolveRouteRules(createNormalizedRouteRulesRouter(routes, '', true), path, true)
}

async function compileClientRouteRules (routeRules: Record<string, Record<string, any>>) {
  const nuxt = {
    options: { app: { baseURL: '/' }, router: { options: { sensitive: false } }, routeRules, _payloadRouteRuleKeys: [] },
    _serverBuilder: { routeRulesMatching },
  } as unknown as Nuxt
  const contents = await routeRulesTemplate.getContents!({ nuxt, app: undefined!, options: routeRulesTemplate.options! })
  return new Function('defu', contents.replace(/^import \{ defu \} from .*$/m, '').replace(/^export const hasRedirects = .*$/m, '').replace('export default', 'return'))(defu) as (path: string) => Record<string, any>
}

describe('route rule matching engines', () => {
  beforeEach(() => {
    vi.resetModules()
  })

  it('resolve the rules of the specification on the server, at build time and on the client', async () => {
    const server = await import('../src/runtime/utils/route-rules.ts')
    const paths = fc.array(pathArbitrary.chain(path => fc.tuple(fc.constant(path), equivalentPathSpellingArbitrary(path), equivalentPathSpellingArbitrary(path, { query: true }))), { minLength: 1, maxLength: 5 })
    const examples = routeRulesExamples.map(([routeRules, paths]) => [routeRules, paths.map(path => [path, path, path] as [string, string, string])] as [typeof routeRules, Array<[string, string, string]>])
    await fc.assert(fc.asyncProperty(routeRulesArbitrary, paths, async (routeRules, paths) => {
      const runtimeRouteRules = { ...routeRules }
      unifyDynamicRouteRuleSegments(runtimeRouteRules)
      Object.assign(state, { fold: true, routeRules, runtimeRouteRules })
      const client = await compileClientRouteRules(routeRules)
      for (const [path, spelling, requestSpelling] of paths) {
        const expected = specRouteRules(routeRules, path)
        const expectedRequest = specRequestRouteRules(routeRules, path)
        expect(server.matchRouteRules(requestSpelling), `server ${requestSpelling}`).toEqual(expectedRequest)
        for (const variant of isSpecPayloadRequest(routeRules, path) ? payloadPathVariants(path) : []) {
          const variantRules = server.matchRouteRules(variant)
          const cacheRules = Object.entries(variantRules).filter(([name, value]) => CACHE_RULE_NAMES.includes(name) && value)
          expect(cacheRules, `server ${variant}`).toEqual([])
          expect(variantRules.headers?.['cache-control'], `server ${variant}`).toBe('private, no-store')
        }
        expect(buildRouteRules(routeRules, spelling), `build ${spelling}`).toEqual(expected)
        expect(pickClientKeys(client(spelling)), `client ${spelling}`).toEqual(pickClientKeys(expected))
      }
    }), { numRuns: 300, examples })
  })

  it('resolve rules for every spelling of a path that are no weaker than those of the path', async () => {
    const server = await import('../src/runtime/utils/route-rules.ts')
    const spelledPaths = fc.array(pathArbitrary.chain(path => fc.tuple(fc.constant(path), pathSpellingArbitrary(path))), { minLength: 1, maxLength: 5 })
    fc.assert(fc.property(headerRouteRulesArbitrary, spelledPaths, (routeRules, paths) => {
      const runtimeRouteRules = { ...routeRules }
      unifyDynamicRouteRuleSegments(runtimeRouteRules)
      Object.assign(state, { fold: true, routeRules, runtimeRouteRules })
      for (const [path, spelling] of paths) {
        expect(weakenedRules(server.matchRouteRules(path), server.matchRouteRules(spelling)), `${path} as ${spelling}`).toEqual([])
      }
    }), { numRuns: 1000 })
  })
})
