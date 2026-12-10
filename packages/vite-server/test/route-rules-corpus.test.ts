import { describe, expect, it, vi } from 'vitest'
import { defu } from 'defu'
import type { Nuxt } from '@nuxt/schema'

import { addRouteRulesTemplate, createRouteRulesMatcher } from '../src/route-rules'
import { CORPUS_METHODS, attempt, generateRouteRulesCorpus, serializeCorpusResults, withoutRepeats } from '../../../test/route-rules-corpus.ts'
import type { CorpusCase } from '../../../test/route-rules-corpus.ts'

const { templates } = vi.hoisted(() => ({ templates: [] as Array<{ getContents: (ctx: { nuxt: Nuxt }) => string }> }))

vi.mock('@nuxt/kit', async importOriginal => ({
  ...await importOriginal<typeof import('@nuxt/kit')>(),
  tryUseNitro: () => undefined,
  addTemplate: (template: { getContents: (ctx: { nuxt: Nuxt }) => string }) => {
    templates.push(template)
    return { dst: 'route-rules.mjs' }
  },
}))

interface Engines {
  build: (path: string) => Record<string, any>
  server: (path: string, method?: string) => Record<string, any>
}

describe('route rule corpus', () => {
  it('resolves the recorded rules for every path and method in the server bundle and at build time', async () => {
    let engines: Engines | undefined
    const setup = ({ fold, routeRules }: CorpusCase) => {
      engines = undefined
      const nuxt = { options: { routeRules, app: { baseURL: '/' }, router: { options: { sensitive: !fold } } } } as unknown as Nuxt
      templates.length = 0
      addRouteRulesTemplate()
      const code = templates[0]!.getContents({ nuxt }).replace(/^import \{ defu \} from .*$/m, '').replace('export default', 'return')
      engines = {
        build: createRouteRulesMatcher(nuxt),
        server: new Function('defu', code)(defu),
      }
    }
    const results = await serializeCorpusResults(generateRouteRulesCorpus({ methods: true }), (_, path) => withoutRepeats({
      build: attempt(() => engines!.build(path)),
      ...Object.fromEntries(CORPUS_METHODS.map(method => [`server ${method}`, attempt(() => engines!.server(path, method))])),
    }, 'server GET', ['server']), setup)
    await expect(results).toMatchFileSnapshot('./__snapshots__/route-rules-corpus.json')
  })
})
