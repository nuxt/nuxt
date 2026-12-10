import { describe, expect, it, vi } from 'vitest'
import fc from 'fast-check'
import { createApp, createRouter, eventHandler, setResponseHeader, toWebHandler } from 'h3'

import { unifyDynamicRouteRuleSegments } from '../src/route-rules.ts'

const state = vi.hoisted(() => ({
  routeRules: {} as Record<string, Record<string, any>>,
  runtimeRouteRules: {} as Record<string, Record<string, any>>,
  serverHandlerRoutes: [] as Array<[string, string, boolean]>,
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
  let compiled: any
  const runtime = () => compiled ||= new Function(`${genServerRouteRulesCode(state.routeRules, true)}\nreturn { normalizePath, normalizeHandlerPath, matchAllRouteRules, matchRouteRuleKeys, matchPayloadRouteRuleKeys }`)()
  return {
    normalizeRouteRulePath: (path: string) => runtime().normalizePath(path),
    normalizeRouteRuleHandlerPath: (path: string) => runtime().normalizeHandlerPath(path),
    matchAllRouteRules: (match: (path: string) => unknown[], path: string) => runtime().matchAllRouteRules(match, path),
    matchRouteRuleKeys: (path: string) => runtime().matchRouteRuleKeys(path),
    matchPayloadRouteRuleKeys: (path: string) => runtime().matchPayloadRouteRuleKeys(path),
    get serverHandlerRoutes () { return state.serverHandlerRoutes },
  }
})

const ROUTE_RULES = {
  '/**': { ssr: true, isr: 60 },
  '/': { headers: { 'x-depth': '0' } },
  '/:a': { headers: { 'x-depth': '1' } },
  '/:a/:b': { headers: { 'x-depth': '2' } },
  '/:a/:b/:c': { headers: { 'x-depth': '3' } },
}

const ROUTES = ['/**', '/a/**', '/:id/**', '/_payload.json', '/a/_payload.json', '/:id/_payload.json', '/a/:id/_payload.json', '/:a/:b', '/a/*', '/a/b/**']
const METHODS = ['GET', 'HEAD', 'POST', 'OPTIONS', 'PUT']
const PATHS = ['/_payload.json', '/a/_payload.json', '/b/_payload.json', '/a/b/_payload.json', '/b/a/_payload.json', '/a/a/_payload.json']

const handlerArbitrary = fc.tuple(fc.constantFrom(...ROUTES), fc.constantFrom('all', 'get', 'head', 'post', 'options'), fc.boolean(), fc.boolean())
  .map(([route, method, renderer, other]) => [route, method, renderer && other] as [string, string, boolean])

/** Register `handlers` and the app renderer as nitropack does, on an h3 v1 app. */
function createNitropackApp (handlers: Array<[string, string, boolean]>) {
  const app = createApp()
  const router = createRouter({ preemptive: true })
  for (const [route, method, renderer] of handlers) {
    router.use(route, eventHandler((event) => {
      setResponseHeader(event, 'x-renderer', String(renderer))
      return ''
    }), method as 'get')
  }
  app.use('/', router.handler)
  const handler = toWebHandler(app)
  return async (method: string, path: string) => {
    const response = await handler(new Request(`http://localhost${path}`, { method }))
    return response.headers.get('x-renderer') === 'true'
  }
}

/**
 * Load the route rules runtime for `handlers` and the app renderer, with a nitropack h3 v1 app for
 * them. `mirrored` reads from the rules of a payload request whether the runtime takes it to reach
 * the app renderer, or `undefined` when the runtime leaves that open.
 */
async function load (handlers: Array<[string, string, boolean]>) {
  state.routeRules = ROUTE_RULES
  state.runtimeRouteRules = { ...ROUTE_RULES }
  unifyDynamicRouteRuleSegments(state.runtimeRouteRules)
  state.serverHandlerRoutes = [...handlers, ['/**', 'all', true]]
  vi.resetModules()
  const { matchRouteRules } = await import('../src/runtime/utils/route-rules.ts')
  return {
    dispatch: createNitropackApp(state.serverHandlerRoutes),
    mirrored: (method: string, path: string) => {
      const rules = matchRouteRules(path, method)
      return rules.isr ? rules.headers?.['x-depth'] === String(path.split('/').length - 2) : undefined
    },
  }
}

describe('nitropack handler dispatch', () => {
  it('reads which handler h3 v1 dispatches a payload request to, or that it depends on earlier requests', async () => {
    await fc.assert(fc.asyncProperty(
      fc.array(handlerArbitrary, { maxLength: 5 }),
      fc.constantFrom(...PATHS),
      fc.array(fc.constantFrom(...METHODS), { minLength: 1, maxLength: 8 }),
      async (handlers, path, methods) => {
        const { dispatch, mirrored } = await load(handlers)
        for (const method of methods) {
          const expected = mirrored(method, path)
          const renderer = await dispatch(method, path)
          if (expected !== undefined) {
            expect(expected, `${method} ${path} with ${JSON.stringify(handlers)} after ${JSON.stringify(methods)}`).toBe(renderer)
          }
        }
      },
    ), { numRuns: 300 })
  }, 60_000)

  it.fails('leaves open a fallback h3 v1 stores on a route while dispatching another path', async () => {
    const { dispatch, mirrored } = await load([['/a/**', 'get', false], ['/:id/_payload.json', 'all', false]])
    await dispatch('POST', '/a/b/_payload.json')
    const renderer = await dispatch('OPTIONS', '/a/_payload.json')
    expect(renderer).toBe(true)
    expect([undefined, renderer]).toContain(mirrored('OPTIONS', '/a/_payload.json'))
  })
})
