import { describe, expect, it, vi } from 'vitest'
import { defu } from 'defu'
import type { Nuxt } from '@nuxt/schema'

import '../../nuxt/src/core/app.ts'
import { routeRulesTemplate } from '../../nuxt/src/core/templates.ts'
import { unifyDynamicRouteRuleSegments } from '../src/route-rules.ts'
import { routeRulesMatching } from '../src/route-rules-matching.ts'
import { createNormalizedRouteRulesRouter, normalizeRouteRules, resolveRouteRules } from '../src/route-rules-utils.ts'
import { CORPUS_METHODS, attempt, generateRouteRulesCorpus, serializeCorpusResults, withoutRepeats } from '../../../test/route-rules-corpus.ts'
import type { CorpusCase } from '../../../test/route-rules-corpus.ts'

const state = vi.hoisted(() => ({
  fold: true,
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
  const compiled = new Map<string, any>()
  const runtime = () => {
    const key = JSON.stringify([state.routeRules, state.fold])
    if (!compiled.has(key)) {
      compiled.set(key, new Function(`${genServerRouteRulesCode(state.routeRules, state.fold)}\nreturn { normalizePath, normalizeHandlerPath, matchAllRouteRules, matchRouteRuleKeys, matchPayloadRouteRuleKeys }`)())
    }
    return compiled.get(key)
  }
  return {
    normalizeRouteRulePath: (path: string) => runtime().normalizePath(path),
    normalizeRouteRuleHandlerPath: (path: string) => runtime().normalizeHandlerPath(path),
    matchAllRouteRules: (match: (path: string) => unknown[], path: string) => runtime().matchAllRouteRules(match, path),
    matchRouteRuleKeys: (path: string) => runtime().matchRouteRuleKeys(path),
    matchPayloadRouteRuleKeys: (path: string) => runtime().matchPayloadRouteRuleKeys(path),
    get serverHandlerRoutes () { return state.serverHandlerRoutes },
  }
})

async function compileClientRouteRules (routeRules: Record<string, Record<string, any>>, fold: boolean) {
  const nuxt = {
    options: { app: { baseURL: '/' }, router: { options: { sensitive: !fold } }, routeRules, _payloadRouteRuleKeys: [] },
    _serverBuilder: { routeRulesMatching },
  } as unknown as Nuxt
  const contents = await routeRulesTemplate.getContents!({ nuxt, app: undefined!, options: routeRulesTemplate.options! })
  return new Function('defu', contents.replace(/^import \{ defu \} from .*$/m, '').replace(/^export const hasRedirects = .*$/m, '').replace('export default', 'return'))(defu) as (path: string) => Record<string, any>
}

interface Engines {
  build: (path: string) => Record<string, any>
  client: (path: string) => Record<string, any>
  server: (path: string, method?: string) => Record<string, any>
}

describe('route rule corpus', () => {
  it('resolves the recorded rules for every path on the server, at build time and on the client', async () => {
    let engines: Engines | undefined
    const setup = async ({ fold, routeRules: config, handlers }: CorpusCase) => {
      engines = undefined
      const routeRules = normalizeRouteRules(config)
      const runtimeRouteRules = { ...routeRules }
      unifyDynamicRouteRuleSegments(runtimeRouteRules)
      Object.assign(state, {
        fold,
        routeRules,
        runtimeRouteRules,
        serverHandlerRoutes: [...handlers.map(h => [h.route, h.method || 'all', false]), ['/**', 'all', true]],
      })
      vi.resetModules()
      const { matchRouteRules } = await import('../src/runtime/utils/route-rules.ts')
      const router = createNormalizedRouteRulesRouter(Object.entries(routeRules).map(([route, data]) => ({ route, method: '', data })), '', fold)
      engines = {
        build: path => resolveRouteRules(router, path, fold),
        client: await compileClientRouteRules(routeRules, fold),
        server: matchRouteRules,
      }
    }
    const results = await serializeCorpusResults(generateRouteRulesCorpus({ innerStar: true }), (_, path) => withoutRepeats({
      build: attempt(() => engines!.build(path)),
      client: attempt(() => engines!.client(path)),
      server: attempt(() => engines!.server(path)),
      ...Object.fromEntries(CORPUS_METHODS.map(method => [`server ${method}`, attempt(() => engines!.server(path, method))])),
    }, 'server', ['server ']), setup)
    await expect(results).toMatchFileSnapshot('./__snapshots__/route-rules-corpus.json')
  }, 60_000)
})
