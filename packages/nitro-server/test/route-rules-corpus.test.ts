import { describe, expect, it, vi } from 'vitest'
import { defu } from 'defu'
import { createMatcherFromFind } from 'h3/rules'
import type { Nuxt } from '@nuxt/schema'
import { getRouteRulesMatching } from '@nuxt/kit/internal'

import '../../nuxt/src/core/app.ts'
import { routeRulesTemplate } from '../../nuxt/src/core/templates.ts'
import { CORPUS_METHODS, attempt, generateRouteRulesCorpus, serializeCorpusResults, withoutRepeats } from '../../../test/route-rules-corpus.ts'
import type { CorpusCase } from '../../../test/route-rules-corpus.ts'
import { loadRouting } from './routing-module.ts'
import type { RoutingModule } from './routing-module.ts'

const state = vi.hoisted(() => ({ routing: undefined as RoutingModule | undefined }))

vi.mock('nitro', () => ({ definePlugin: (plugin: unknown) => plugin }))
vi.mock('nitro/app', async () => {
  const { createMatcherFromFind } = await import('h3/rules')
  const { setServedRouteRules } = await import('../src/runtime/utils/route-rule-readings.ts')
  const nitroApp = {}
  setServedRouteRules(nitroApp, (method, path) => state.routing!.getServedRouteRules(method, path))
  return { getRouteRules: (method: string, path: string) => createMatcherFromFind(state.routing!.findRouteRules)(method, path), useNitroApp: () => nitroApp }
})
vi.mock('#nitro/virtual/routing', () => ({
  setPayloadPathResolver: (resolver: (method: string, path: string) => string | undefined) => state.routing!.setPayloadPathResolver(resolver),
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

async function compileClientRouteRules (routeRules: Record<string, Record<string, any>>, fold: boolean) {
  const nuxt = {
    options: { _nitroMajor: 3, app: { baseURL: '/' }, router: { options: { sensitive: !fold } }, routeRules, _payloadRouteRuleKeys: [] },
  } as unknown as Nuxt
  const contents = await routeRulesTemplate.getContents!({ nuxt, app: undefined!, options: routeRulesTemplate.options! })
  return new Function('defu', contents.replace(/^import \{ defu \} from .*$/m, '').replace(/^import routerOptions from .*$/m, `const routerOptions = { sensitive: ${!fold} }`).replace(/^export const hasRedirects = .*$/m, '').replace('export default', 'return'))(defu) as (path: string) => Record<string, any>
}

interface Engines {
  build: (path: string) => Record<string, any>
  client: (path: string) => Record<string, any>
  server: (path: string, method?: string) => Record<string, any>
  request: (method: string, path: string) => Record<string, any>
}

describe('route rule corpus', () => {
  it('resolves the recorded rules for every path and method on the server, at build time and on the client', async () => {
    let engines: Engines | undefined
    const setup = async ({ fold, routeRules, handlers }: CorpusCase) => {
      engines = undefined
      const { matchRouteRules } = await import('../src/runtime/utils/route-rules.ts')
      const { default: payloadRouteRulesPlugin } = await import('../src/runtime/plugins/payload-route-rules.ts')
      const matching = getRouteRulesMatching(undefined)
      const router = matching.createRouter(Object.entries(routeRules).map(([route, data]) => ({ route, method: '', data })), fold)
      const client = await compileClientRouteRules(routeRules, fold)
      state.routing = await loadRouting(routeRules, '/', { fold, handlers })
      ;(payloadRouteRulesPlugin as unknown as () => void)()
      const nitro = createMatcherFromFind(state.routing.findRouteRules)
      engines = {
        build: path => matching.resolveRouteRules(router, path, fold),
        client,
        server: matchRouteRules,
        request: (method, path) => (nitro(method, path).routeRules ?? {}) as Record<string, any>,
      }
    }
    const results = await serializeCorpusResults(generateRouteRulesCorpus({ methods: true }), (_, path) => withoutRepeats({
      build: attempt(() => engines!.build(path)),
      client: attempt(() => engines!.client(path)),
      ...Object.fromEntries(CORPUS_METHODS.flatMap(method => [
        [`server ${method}`, attempt(() => engines!.server(path, method))],
        [`request ${method}`, attempt(() => engines!.request(method, path))],
      ])),
    }, 'server GET', ['server', 'request']), setup)
    await expect(results).toMatchFileSnapshot('./__snapshots__/route-rules-corpus.json')
  }, 60_000)
})
