import { beforeEach, describe, expect, it, vi } from 'vitest'
import fc from 'fast-check'
import { defu } from 'defu'
import type { Nuxt } from '@nuxt/schema'

import '../../nuxt/src/core/app.ts'
import { routeRulesTemplate } from '../../nuxt/src/core/templates.ts'
import { createNormalizedRouteRulesRouter, resolveRouteRules } from '../../nuxt/src/core/utils/route-rules.ts'
import { unifyDynamicRouteRuleSegments } from '../src/route-rules.ts'

const state = vi.hoisted(() => ({
  fold: true,
  routeRules: {} as Record<string, Record<string, any>>,
}))

vi.mock('nitropack/runtime', () => ({
  useRuntimeConfig: () => ({ app: { baseURL: '/' }, nitro: { routeRules: state.routeRules } }),
}))
vi.mock('#internal/nuxt/route-rules.mjs', async () => {
  const { genServerRouteRulesCode } = await import('../src/route-rules.ts')
  let compiled: { routeRules: unknown, fold: boolean, runtime: any } | undefined
  const runtime = () => {
    if (compiled?.routeRules !== state.routeRules || compiled.fold !== state.fold) {
      const code = `${genServerRouteRulesCode(state.routeRules, state.fold)}\nreturn { normalizePath, normalizeHandlerPath, matchAllRouteRules, matchRouteRuleKeys, matchPayloadRouteRuleKeys }`
      compiled = { routeRules: state.routeRules, fold: state.fold, runtime: new Function(code)() }
    }
    return compiled.runtime
  }
  return {
    normalizeRouteRulePath: (path: string) => runtime().normalizePath(path, state.fold),
    normalizeRouteRuleHandlerPath: (path: string) => runtime().normalizeHandlerPath(path),
    matchAllRouteRules: (match: (path: string) => unknown[], path: string) => runtime().matchAllRouteRules(match, path),
    matchRouteRuleKeys: (path: string) => runtime().matchRouteRuleKeys(path),
    matchPayloadRouteRuleKeys: (path: string) => runtime().matchPayloadRouteRuleKeys(path),
  }
})

type Segment = { kind: 'static', text: string } | { kind: 'param' } | { kind: 'wildcard' }

function parseKey (key: string): Segment[] {
  return key.split('/').slice(1).filter(Boolean).map(text =>
    text === '**' ? { kind: 'wildcard' } : text === '*' || text.startsWith(':') ? { kind: 'param' } : { kind: 'static', text: text.toLowerCase() })
}

function pathSegments (path: string): string[] {
  const segments = (path.endsWith('/') ? path.slice(0, -1) : path).split('/').slice(1)
  if (segments.at(-1) === '') { segments.pop() }
  return segments
}

function keyMatches (key: Segment[], path: string[]): boolean {
  for (const [i, segment] of key.entries()) {
    if (segment.kind === 'wildcard') { return true }
    if (i >= path.length) { return false }
    if (segment.kind === 'static' && segment.text !== path[i]) { return false }
  }
  return key.length === path.length
}

const RANK = { wildcard: 0, param: 1, static: 2 }

const rank = (segment: Segment | undefined) => segment ? RANK[segment.kind] : 3

function compareKeys (a: Segment[], b: Segment[]): number {
  for (let i = 0; i < Math.max(a.length, b.length); i++) {
    const order = rank(a[i]) - rank(b[i])
    if (order) { return order }
  }
  return 0
}

/** Rules for a lowercase path without dot segments, encoded characters or repeated slashes. */
function specRouteRules (routeRules: Record<string, Record<string, any>>, path: string) {
  const segments = pathSegments(path)
  const matches = Object.keys(routeRules)
    .map(key => ({ key, segments: parseKey(key) }))
    .filter(({ segments: key }) => keyMatches(key, segments))
    .sort((a, b) => compareKeys(a.segments, b.segments))
  return defu({}, ...matches.reverse().map(({ key }) => routeRules[key]!))
}

function buildRouteRules (routeRules: Record<string, Record<string, any>>, path: string) {
  const routes = Object.entries(routeRules).map(([route, data]) => ({ route, method: '', data }))
  return resolveRouteRules(createNormalizedRouteRulesRouter(routes, '', true), path, true)
}

async function compileClientRouteRules (routeRules: Record<string, Record<string, any>>) {
  const nuxt = {
    options: { app: { baseURL: '/' }, router: { options: { sensitive: false } }, routeRules },
  } as unknown as Nuxt
  const contents = await routeRulesTemplate.getContents!({ nuxt, app: undefined!, options: routeRulesTemplate.options! })
  const code = contents
    .replace(/^import \{ defu \} from .*$/m, '')
    .replace(/^import routerOptions from .*$/m, 'const routerOptions = { sensitive: false }')
    .replace(/^export const hasRedirects = .*$/m, '')
    .replace('export default', 'return')
  return new Function('defu', code)(defu) as (path: string) => Record<string, any>
}

const STATIC_SEGMENTS = ['a', 'b', 'A', '_payload.json']

const keySegment = fc.oneof(fc.constantFrom(...STATIC_SEGMENTS), fc.constant(':p'), fc.constant(':q'), fc.constant('*'))
const key = fc.tuple(fc.array(keySegment, { maxLength: 3 }), fc.boolean())
  .map(([segments, wildcard]) => '/' + [...segments, ...wildcard ? ['**'] : []].join('/'))
const routeRules = fc.uniqueArray(key, { minLength: 1, maxLength: 6 })
  .chain(keys => fc.tuple(fc.constant(keys), fc.array(fc.boolean(), { minLength: keys.length, maxLength: keys.length })))
  .map(([keys, ssr]) => Object.fromEntries(keys.map((key, i) => [key, { ssr: ssr[i], appLayout: key }])))
const path = fc.tuple(fc.array(fc.constantFrom('a', 'b', 'c', '_payload.json'), { maxLength: 4 }), fc.boolean())
  .map(([segments, slash]) => '/' + segments.join('/') + (slash && segments.length ? '/' : ''))

describe('route rule matching engines', () => {
  beforeEach(() => {
    vi.resetModules()
  })

  it('resolve the rules of the specification on the server, at build time and on the client', async () => {
    const server = await import('../src/runtime/utils/route-rules.ts')
    await fc.assert(fc.asyncProperty(routeRules, fc.array(path, { minLength: 1, maxLength: 5 }), async (routeRules, paths) => {
      const runtimeRouteRules = { ...routeRules }
      unifyDynamicRouteRuleSegments(runtimeRouteRules)
      Object.assign(state, { fold: true, routeRules: runtimeRouteRules })
      const client = await compileClientRouteRules(routeRules)
      for (const path of paths) {
        const expected = specRouteRules(routeRules, path)
        expect(server.matchRouteRules(path), `server ${path}`).toEqual(expected)
        expect(buildRouteRules(routeRules, path), `build ${path}`).toEqual(expected)
        expect(client(path), `client ${path}`).toEqual(expected)
      }
    }), { numRuns: 300 })
  })
})
