import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import fc from 'fast-check'
import { defu } from 'defu'
import type { Nuxt } from '@nuxt/schema'

import '../../nuxt/src/core/app.ts'
import { routeRulesTemplate } from '../../nuxt/src/core/templates.ts'
import { unifyDynamicRouteRuleSegments } from '../src/route-rules.ts'
import { routeRulesMatching } from '../src/route-rules-matching.ts'
import { createNormalizedRouteRulesRouter, resolveRouteRules } from '../src/route-rules-utils.ts'
import { captureConsole } from '../../../test/capture-console.ts'
import type { ConsoleCapture } from '../../../test/capture-console.ts'
import { droppedMiddleware, equivalentPathSpellingArbitrary, headerRouteRulesArbitrary, isSpecPayloadRequest, middlewareRouteRulesArbitrary, middlewareRouteRulesExamples, pathArbitrary, pathSpellingArbitrary, payloadPathVariants, pickClientKeys, routeRulesArbitrary, routeRulesExamples, separatedPathArbitrary, separatedRouteRulesExamples, specPathReadings, specReadingKeys, specReadingsRouteRules, specRequestRouteRules, specRouteRules, weakenedRules } from '../../../test/route-rules-spec.ts'

const CACHE_RULE_NAMES = ['cache', 'swr', 'isr']

let logs: ConsoleCapture
beforeEach(() => {
  logs = captureConsole()
})
afterEach(() => {
  logs.restore()
  logs.expectOnly([/^\[NUXT_B7022\]/m])
})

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
      const code = `${genServerRouteRulesCode(state.routeRules, state.fold)}\nreturn { normalizePath, normalizeHandlerPath, routePathReadings, matchRouteRuleKeys, matchPayloadRouteRuleKeys }`
      compiled = { routeRules: state.routeRules, fold: state.fold, runtime: new Function(code)() }
    }
    return compiled.runtime
  }
  return {
    normalizeRouteRulePath: (path: string) => runtime().normalizePath(path),
    normalizeRouteRuleHandlerPath: (path: string) => runtime().normalizeHandlerPath(path),
    routePathReadings: (path: string) => runtime().routePathReadings(path),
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
      unifyDynamicRouteRuleSegments(runtimeRouteRules, true)
      Object.assign(state, { fold: true, routeRules, runtimeRouteRules })
      const client = await compileClientRouteRules(routeRules)
      for (const [path, spelling, requestSpelling] of paths) {
        const expected = specRouteRules(routeRules, path)
        const expectedRequest = specRequestRouteRules(routeRules, path)
        expect(server.matchRouteRules(requestSpelling), `server ${requestSpelling}`).toEqual(expectedRequest)
        for (const variant of isSpecPayloadRequest(routeRules, path) ? payloadPathVariants(path) : []) {
          // h3 decodes `%2e` before the route rules are matched
          const variantRules = server.matchRouteRules(variant.replace('/%2e/', '/./'))
          const cacheRules = Object.entries(variantRules).filter(([name, value]) => CACHE_RULE_NAMES.includes(name) && value)
          expect(cacheRules, `server ${variant}`).toEqual([])
          expect(variantRules.headers?.['cache-control'], `server ${variant}`).toBe('private, no-store')
        }
        expect(buildRouteRules(routeRules, spelling), `build ${spelling}`).toEqual(expected)
        expect(pickClientKeys(client(spelling)), `client ${spelling}`).toEqual(pickClientKeys(expected))
      }
    }), { numRuns: 300, examples })
  })

  it('resolve the rules of the specification for every reading of a path with separated segments', async () => {
    const server = await import('../src/runtime/utils/route-rules.ts')
    const options = { emptyParam: true }
    await fc.assert(fc.asyncProperty(routeRulesArbitrary, fc.array(separatedPathArbitrary, { minLength: 1, maxLength: 5 }), async (routeRules, paths) => {
      const runtimeRouteRules = { ...routeRules }
      unifyDynamicRouteRuleSegments(runtimeRouteRules, true)
      Object.assign(state, { fold: true, routeRules, runtimeRouteRules })
      const client = await compileClientRouteRules(routeRules)
      for (const path of paths) {
        const expected = specReadingsRouteRules(routeRules, path, options)
        expect(buildRouteRules(routeRules, path), `build ${path}`).toEqual(expected)
        expect(pickClientKeys(client(path)), `client ${path}`).toEqual(pickClientKeys(expected))
        const readingKeys = specReadingKeys(routeRules, path, options)
        const ambiguous = readingKeys.some(keys => keys.join() !== readingKeys[0]!.join())
        const expectedServer: Record<string, any> = { ...expected }
        if (ambiguous) {
          for (const name of CACHE_RULE_NAMES) {
            if (expectedServer[name]) { delete expectedServer[name] }
          }
          if (specPathReadings(path).some(reading => specRouteRules(routeRules, reading, options).ssr === false)) { expectedServer.ssr = false }
        }
        expect(server.matchRouteRules(path), `server ${path}`).toEqual(expectedServer)
      }
    }), { numRuns: 300, examples: separatedRouteRulesExamples })
  })

  it.each<[name: string, routeRules: Record<string, Record<string, any>>, paths: string[], expected: Record<string, any>]>([
    [
      'keys with the same rules around another key',
      { '/*/**': {}, '/:p/*/**': { ssr: false, isr: false }, '/*/*/**': { ssr: true }, '/:q/*/**': { ssr: false, isr: false } },
      ['/a/a'],
      { ssr: false, isr: false },
    ],
    [
      'a key that repeats a param name',
      { '/:q/*': { ssr: false, isr: true }, '/:p/:p': { ssr: true }, '/:q/A/_payload.json': {}, '/*': {}, '/:p/:q': { ssr: false, isr: true } },
      ['/a/a'],
      { ssr: false, isr: true },
    ],
    [
      'keys that differ in letter case and param names',
      { '/:q/:p/a/**': {}, '/:p/:q/A/**': { appLayout: '/:p/:q/A/**' }, '/:q/:q/a/**': { appLayout: '/:q/:q/a/**' } },
      ['/a%2fa/a'],
      { appLayout: '/:q/:q/a/**' },
    ],
    [
      'keys that differ in letter case and unnamed segments',
      { '/:q/:q/a/**': {}, '/*/:p/A/**': { appLayout: '/*/:p/A/**' }, '/:q/*/a/**': { appLayout: '/:q/*/a/**' } },
      ['/a//a'],
      { appLayout: '/:q/*/a/**' },
    ],
    [
      'keys around a less specific key',
      { '/A/:p': {}, '/a/:q': { appLayout: 'q' }, '/:p/b': {}, '/A/:r': { appLayout: 'r' } },
      ['/a/b'],
      { appLayout: 'r' },
    ],
    [
      'keys around a key with overlapping constraints',
      { '/:z(\\d+)/:q': {}, '/:p/:y([a-z0-9]+)': { appMiddleware: { auth: false } }, '/:x(\\d+)/:q': { appMiddleware: { auth: true } }, '/:z(\\d+)/:r': {} },
      ['/1/a'],
      { appMiddleware: { auth: true } },
    ],
    [
      'keys with array values',
      { '/A/:p': { cache: { varies: ['a'] } }, '/a/:q': { cache: { varies: ['b'] } }, '/A/:r': { cache: { varies: ['c'] }, headers: { 'set-cookie': ['s=1'] } } },
      ['/a/b'],
      { cache: { varies: ['c', 'b', 'a'] }, headers: { 'set-cookie': ['s=1'] } },
    ],
    [
      'keys that differ only in param names around a disabled rule',
      { '/:p': { cache: { varies: ['a'] } }, '/:q': { cache: false }, '/:r': { cache: { varies: ['b'] } } },
      ['/a'],
      { cache: { varies: ['b', 'a'] } },
    ],
  ])('apply each equally specific rule once, in the order of the keys, for %s', async (_, routeRules, paths, expected) => {
    const server = await import('../src/runtime/utils/route-rules.ts')
    const runtimeRouteRules = { ...routeRules }
    unifyDynamicRouteRuleSegments(runtimeRouteRules, true)
    Object.assign(state, { fold: true, routeRules, runtimeRouteRules })
    const client = await compileClientRouteRules(routeRules)
    for (const path of paths) {
      expect.soft(server.matchRouteRules(path), `server ${path}`).toEqual(expected)
      expect.soft(buildRouteRules(routeRules, path), `build ${path}`).toEqual(expected)
      expect.soft(pickClientKeys(client(path)), `client ${path}`).toEqual(pickClientKeys(expected))
    }
  })

  it('keep every named app middleware that the rules of any one reading of a path enable, at build time and on the client', async () => {
    await fc.assert(fc.asyncProperty(middlewareRouteRulesArbitrary, fc.array(separatedPathArbitrary, { minLength: 1, maxLength: 5 }), async (routeRules, paths) => {
      const client = await compileClientRouteRules(routeRules)
      for (const path of paths) {
        const expected = specReadingsRouteRules(routeRules, path, { emptyParam: true })
        for (const [name, rules] of [['build', buildRouteRules(routeRules, path)], ['client', client(path)]] as const) {
          expect(droppedMiddleware(routeRules, path, rules, { emptyParam: true }), `${name} ${path}`).toEqual([])
          expect(pickClientKeys(rules), `${name} ${path}`).toEqual(pickClientKeys(expected))
        }
      }
    }), { numRuns: 300, examples: middlewareRouteRulesExamples })
  })

  it('resolve rules for every spelling of a path that are no weaker than those of the path', async () => {
    const server = await import('../src/runtime/utils/route-rules.ts')
    const spelledPaths = fc.array(pathArbitrary.chain(path => fc.tuple(fc.constant(path), pathSpellingArbitrary(path))), { minLength: 1, maxLength: 5 })
    fc.assert(fc.property(headerRouteRulesArbitrary, spelledPaths, (routeRules, paths) => {
      const runtimeRouteRules = { ...routeRules }
      unifyDynamicRouteRuleSegments(runtimeRouteRules, true)
      Object.assign(state, { fold: true, routeRules, runtimeRouteRules })
      for (const [path, spelling] of paths) {
        expect(weakenedRules(server.matchRouteRules(path), server.matchRouteRules(spelling)), `${path} as ${spelling}`).toEqual([])
      }
    }), { numRuns: 1000 })
  })
})
