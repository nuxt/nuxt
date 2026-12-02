import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest'
import fc from 'fast-check'
import { defu } from 'defu'
import { alternatePathReadings, createMatcherFromFind } from 'h3/rules'
import { createHooks } from 'hookable'
import { mockEvent } from 'nitro/h3'
import type { NitroApp } from 'nitro/types'
import type { Nuxt } from '@nuxt/schema'
import { assertSupportedRouteRuleKey, getRouteRulesMatching, routePathReadings } from '@nuxt/kit/internal'

import '../../nuxt/src/core/app.ts'
import { routeRulesTemplate } from '../../nuxt/src/core/templates.ts'
import { droppedMiddleware, equivalentPathSpellingArbitrary, headerRouteRulesArbitrary, isSpecPayloadRequest, middlewareRouteRulesArbitrary, middlewareRouteRulesExamples, pathArbitrary, pathSpellingArbitrary, payloadPathVariants, pickClientKeys, routeRulesArbitrary, routeRulesExamples, separatedPathArbitrary, specPathReadings, specReadingsRouteRules, specRequestRouteRules, specRouteRules, weakenedRules } from '../../../test/route-rules-spec.ts'
import { generateRouteRulesCorpusPaths } from '../../../test/route-rules-corpus.ts'
import { getReadingRouteRules } from '../src/runtime/utils/route-rule-readings.ts'
import { captureConsole } from '../../../test/capture-console.ts'
import type { ConsoleCapture } from '../../../test/capture-console.ts'
import { loadRouting } from './routing-module.ts'
import type { RoutingModule } from './routing-module.ts'

const state = vi.hoisted(() => ({ routing: undefined as RoutingModule | undefined }))

let logs: ConsoleCapture
beforeAll(() => {
  logs = captureConsole()
})
afterEach(() => {
  try {
    logs.expectOnly([
      /^\[NUXT_B40(?:2[267]|3[0-6])\]/m,
      /^\[NUXT_B7022\]/m,
      /^\[h3\] rules:/m,
    ])
  } finally {
    logs.clear()
  }
})
afterAll(() => {
  logs.restore()
})

vi.mock('nitro', () => ({ definePlugin: (plugin: unknown) => plugin }))
vi.mock('nitro/app', async () => {
  const { createMatcherFromFind } = await import('h3/rules')
  const { setServedRouteRules } = await import('../src/runtime/utils/route-rule-readings.ts')
  const nitroApp = {}
  setServedRouteRules(nitroApp, (method, path) => state.routing!.getServedRouteRules(method, path))
  return { getRouteRules: (method: string, path: string) => createMatcherFromFind(state.routing!.findRouteRules)(method, path), useNitroApp: () => nitroApp }
})
vi.mock('#nitro/virtual/routing', () => ({
  setPayloadPageResolver: (resolver: (method: string, path: string) => string | undefined) => state.routing!.setPayloadPageResolver(resolver),
  getServedRouteRules: (method: string, path: string) => state.routing!.getServedRouteRules(method, path),
  getServedReadingRouteRules: (...args: Parameters<RoutingModule['getServedReadingRouteRules']>) => state.routing!.getServedReadingRouteRules(...args),
}))
vi.mock('#internal/nuxt/host', async () => {
  const { readFileSync } = await import('node:fs')
  const { version } = JSON.parse(readFileSync(new URL('../../nuxt/package.json', import.meta.url), 'utf8')) as { version: string }
  return import(`../src/runtime/host/nuxt${version.split('.')[0]}.ts`)
})
vi.mock('nuxt/internal/renderer-config', async importOriginal => ({
  ...await importOriginal<Record<string, unknown>>(),
  NUXT_RUNTIME_PAYLOAD_EXTRACTION: true,
}))

const SPEC_OPTIONS = { star: 'any' } as const

const PARAM_RE = /:\w+/g

/** Whether the Nitro v3 server builder accepts a key, and rou3 1.0, which rejects repeated param names. */
function isValidKey (key: string) {
  try {
    assertSupportedRouteRuleKey(key, 'any')
  } catch {
    return false
  }
  const params = key.match(PARAM_RE) || []
  return new Set(params).size === params.length
}

/** Nitro removes a rule set to `false` instead of keeping the value. */
const withoutDisabledRules = (rules: Record<string, any>) => Object.fromEntries(Object.entries(rules).filter(([, value]) => value !== false))

function buildRouteRules (routeRules: Record<string, Record<string, any>>, path: string) {
  const matching = getRouteRulesMatching(undefined)
  const routes = Object.entries(routeRules).map(([route, data]) => ({ route, method: '', data }))
  return matching.resolveRouteRules(matching.createRouter(routes, true), path, true)
}

async function compileClientRouteRules (routeRules: Record<string, Record<string, any>>) {
  const nuxt = {
    options: { _nitroMajor: 3, app: { baseURL: '/' }, router: { options: { caseSensitive: false } }, routeRules, _payloadRouteRuleKeys: [] },
  } as unknown as Nuxt
  const contents = await routeRulesTemplate.getContents!({ nuxt, app: undefined!, options: routeRulesTemplate.options! })
  return new Function('defu', contents.replace(/^import \{ defu \} from .*$/m, '').replace(/^import routerOptions from .*$/m, 'const routerOptions = { sensitive: false }').replace(/^export const hasRedirects = .*$/m, '').replace('export default', 'return'))(defu) as (path: string) => Record<string, any>
}

describe('route rule matching engines', () => {
  async function load (routeRules: Record<string, Record<string, any>>) {
    const { matchRouteRules } = await import('../src/runtime/utils/route-rules.ts')
    const { default: payloadRouteRulesPlugin } = await import('../src/runtime/plugins/payload-route-rules.ts')
    state.routing = await loadRouting(routeRules)
    ;(payloadRouteRulesPlugin as unknown as () => void)()
    const nitro = createMatcherFromFind(state.routing.findRouteRules)
    return {
      build: (path: string) => buildRouteRules(routeRules, path),
      client: await compileClientRouteRules(routeRules),
      server: matchRouteRules,
      request: (path: string) => (nitro('GET', path).routeRules ?? {}) as Record<string, any>,
    }
  }

  // h3 also reads a path decoded more than once, which the specification leaves out, and matches
  // the static segments of a key against a path as written, as vue-router does
  const paths = fc.array(pathArbitrary.filter(path => !path.includes('%25')).chain(path => fc.tuple(fc.constant(path), equivalentPathSpellingArbitrary(path), equivalentPathSpellingArbitrary(path, { encode: false }))), { minLength: 1, maxLength: 5 })
  const examples = routeRulesExamples.map(([routeRules, paths]) => [routeRules, paths.map(path => [path, path, path] as [string, string, string])] as [typeof routeRules, Array<[string, string, string]>])

  it('resolve the rules of the specification on the nitro server, at build time and on the client', async () => {
    await fc.assert(fc.asyncProperty(routeRulesArbitrary.filter(routeRules => Object.keys(routeRules).every(isValidKey)), paths, async (routeRules, paths) => {
      const { build, client, server, request } = await load(routeRules)
      for (const [path, spelling, serverSpelling] of paths) {
        const expected = specRouteRules(routeRules, path, SPEC_OPTIONS)
        expect(build(spelling), `build ${spelling}`).toEqual(expected)
        expect(pickClientKeys(client(spelling)), `client ${spelling}`).toEqual(pickClientKeys(expected))
        const expectedRequest = withoutDisabledRules(specRequestRouteRules(routeRules, path, SPEC_OPTIONS))
        expect(server(serverSpelling), `server ${serverSpelling}`).toEqual(expectedRequest)
        expect(request(serverSpelling), `server request ${serverSpelling}`).toEqual(expectedRequest)
        for (const variant of isSpecPayloadRequest(routeRules, path, SPEC_OPTIONS) ? payloadPathVariants(path) : []) {
          expect(request(variant), `server request ${variant}`).toEqual(expectedRequest)
        }
      }
    }), { numRuns: 300, examples })
  }, 60_000)

  it('resolve the rules of the specification for every reading of a path with separated segments at build time and on the client', async () => {
    const examples: Array<[Record<string, Record<string, any>>, string[]]> = [
      [{ '/a/**': { appLayout: '/a/**' }, '/:p/b': { appLayout: '/:p/b' } }, ['/a//b', '/a%2fb']],
    ]
    await fc.assert(fc.asyncProperty(routeRulesArbitrary.filter(routeRules => Object.keys(routeRules).every(isValidKey)), fc.array(separatedPathArbitrary, { minLength: 1, maxLength: 5 }), async (routeRules, paths) => {
      const { build, client } = await load(routeRules)
      for (const path of paths) {
        const expected = specReadingsRouteRules(routeRules, path, SPEC_OPTIONS)
        expect(build(path), `build ${path}`).toEqual(expected)
        expect(pickClientKeys(client(path)), `client ${path}`).toEqual(pickClientKeys(expected))
      }
    }), { numRuns: 300, examples })
  }, 60_000)

  it('keep every named app middleware that the rules of any one reading of a path enable, at build time and on the client', async () => {
    await fc.assert(fc.asyncProperty(middlewareRouteRulesArbitrary.filter(routeRules => Object.keys(routeRules).every(isValidKey)), fc.array(separatedPathArbitrary, { minLength: 1, maxLength: 5 }), async (routeRules, paths) => {
      const client = await compileClientRouteRules(routeRules)
      for (const path of paths) {
        const expected = specReadingsRouteRules(routeRules, path, SPEC_OPTIONS)
        for (const [name, rules] of [['build', buildRouteRules(routeRules, path)], ['client', client(path)]] as const) {
          expect(droppedMiddleware(routeRules, path, rules, SPEC_OPTIONS), `${name} ${path}`).toEqual([])
          expect(pickClientKeys(rules), `${name} ${path}`).toEqual(pickClientKeys(expected))
        }
      }
    }), { numRuns: 300, examples: middlewareRouteRulesExamples })
  }, 60_000)

  it('resolve rules for a request with separated segments that are no weaker than those of any of its readings', async () => {
    const { default: readingsPlugin } = await import('../src/runtime/plugins/route-rule-readings.ts')
    const hooks = createHooks<Record<string, (...args: any[]) => void>>()
    ;(readingsPlugin as unknown as (app: NitroApp) => void)({ hooks } as unknown as NitroApp)
    const pickCaching = (rules: Record<string, any>) => {
      const headers = Object.entries(rules.headers || {}).filter(([name]) => name === 'cache-control' || name.startsWith('access-control-'))
      return Object.fromEntries([...Object.entries(rules).filter(([name]) => name === 'isr' || name === 'cache'), ...headers.length ? [['headers', Object.fromEntries(headers)]] : []].sort(([a], [b]) => a < b ? -1 : 1))
    }
    const examples: Array<[Record<string, Record<string, any>>, string[]]> = [
      [{ '/a/**': { headers: { 'cache-control': 'private, no-store', 'access-control-allow-origin': 'https://a.example' } }, '/a/:p': { isr: true, headers: { 'cache-control': 'public, max-age=60', 'access-control-allow-origin': '*' } } }, ['/a/b%2fc']],
      [{ '/:q/:p/**': { headers: { 'access-control-allow-origin': 'https://a.example' } }, '/:p/*': { headers: { 'access-control-allow-origin': '*' } }, '/:q/:p/A/**': { headers: { 'access-control-allow-origin': '*' } } }, ['/a%2fa//a/a']],
    ]
    await fc.assert(fc.asyncProperty(headerRouteRulesArbitrary.filter(routeRules => Object.keys(routeRules).every(isValidKey)), fc.array(separatedPathArbitrary, { minLength: 1, maxLength: 5 }), async (routeRules, paths) => {
      const { request } = await load(routeRules)
      for (const path of paths) {
        const event = mockEvent(`http://nuxt${path}`)
        await hooks.callHook('request', event)
        const rules = pickCaching(getReadingRouteRules(event.context) ?? request(path))
        for (const reading of specPathReadings(path)) {
          expect(weakenedRules(pickCaching(specRouteRules(routeRules, reading, SPEC_OPTIONS)), rules), `${reading} as ${path}`).toEqual([])
        }
      }
    }), { numRuns: 300, examples })
  }, 60_000)
})

describe('readings of a request path', () => {
  const rawPathArbitrary = fc.oneof(separatedPathArbitrary, pathArbitrary.chain(path => pathSpellingArbitrary(path)))
    .map(path => path.replace(/\?.*$/, ''))
  const corpusPaths = [...new Set(generateRouteRulesCorpusPaths().map(path => path.replace(/\?.*$/, '')))]
  const DOT_SEGMENT_RE = /(?:^|\/)(?:\.|%2e){1,2}(?=\/|$)/i
  const ENCODED_SLASH_RE = /%2f/i

  it('are those h3 merges, besides a reading with a dot segment, an encoded slash or a leading `//`', () => {
    fc.assert(fc.property(rawPathArbitrary, (path) => {
      const merged = [path, ...alternatePathReadings(path) ?? []]
      for (const reading of routePathReadings(path).slice(1)) {
        const kept = DOT_SEGMENT_RE.test(reading) || ENCODED_SLASH_RE.test(reading) || reading.startsWith('//')
        expect(merged.includes(reading), `${reading} of ${path}`).toBe(!kept)
      }
    }), { numRuns: 5000, examples: corpusPaths.map(path => [path]) })
  })

  it('resolve served rules for the path as written, then the rules h3 applies to each reading it merges and to each other reading of the path', async () => {
    const layoutRouteRules = routeRulesArbitrary
      .filter(routeRules => Object.keys(routeRules).every(isValidKey))
      .map(routeRules => Object.fromEntries(Object.entries(routeRules).map(([key, rules]) => [key, { ...rules, appLayout: key }])) as Record<string, Record<string, any>>)
    await fc.assert(fc.asyncProperty(layoutRouteRules, fc.array(rawPathArbitrary, { minLength: 1, maxLength: 5 }), async (routeRules, paths) => {
      const routing = await loadRouting(routeRules)
      for (const path of paths) {
        const merged: string[] = []
        createMatcherFromFind((method, reading) => {
          merged.push(reading)
          return routing.findRouteRules(method, reading)
        })('GET', path)
        expect(merged, path).toEqual([path, ...alternatePathReadings(path) ?? []])
        const readings = [...merged, ...routePathReadings(path).filter(reading => !merged.includes(reading))]
        const match = createMatcherFromFind(routing.findRouteRules)
        expect(routing.getServedReadingRouteRules('GET', path), path).toEqual([routing.getServedRouteRules('GET', path), ...readings.slice(1).map(reading => match('GET', reading).routeRules)])
      }
    }), { numRuns: 300 })
  }, 60_000)
})
