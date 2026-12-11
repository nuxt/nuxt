import { describe, it, vi } from 'vitest'
import type { Nuxt } from '@nuxt/schema'

import { addRouteRulesTemplate, createRouteRulesMatcher } from '../src/route-rules'
import { assertNoWeakerThanMain, assertSameAsMainForSingleReadingPaths, createNuxt, mainKit, mainViteServer } from '../../../test/route-rules-main.ts'
import { evaluateRouteRulesMatcher } from './route-rules-matcher.ts'
import { addRouteRulesTemplate as addMainRouteRulesTemplate } from '../../../test/route-rules-main-oracle/vite-server/route-rules.ts'

const { templates } = vi.hoisted(() => ({ templates: [] as Array<{ getContents: (ctx: { nuxt: Nuxt }) => string }> }))

vi.mock('@nuxt/kit', async importOriginal => ({
  ...await importOriginal<typeof import('@nuxt/kit')>(),
  tryUseNitro: () => undefined,
  addTemplate: (template: { getContents: (ctx: { nuxt: Nuxt }) => string }) => {
    templates.push(template)
    return { dst: 'route-rules.mjs' }
  },
}))

type RouteRules = Record<string, Record<string, any>>

const build = (routeRules: RouteRules) => createRouteRulesMatcher(createNuxt(routeRules))

function compileServer (addTemplate: () => string) {
  return (routeRules: RouteRules) => {
    templates.length = 0
    addTemplate()
    return evaluateRouteRulesMatcher(templates[0]!.getContents({ nuxt: createNuxt(routeRules) }))
  }
}

const server = compileServer(addRouteRulesTemplate)
const mainServer = compileServer(addMainRouteRulesTemplate)

const examples: Array<[RouteRules, string[]]> = [
  [{ '/en/:page': { appMiddleware: { auth: false } }, '/:locale/admin/**': { appMiddleware: { auth: true } } }, ['/en/admin%2Fusers']],
]

describe('route rule resolution compared with origin/main', () => {
  it('resolves the rules main resolves for a path with a single reading at build time', async () => {
    await assertSameAsMainForSingleReadingPaths(mainViteServer.build, build, { numRuns: 1000 })
  })

  it('resolves the rules main resolves for a path with a single reading in the server bundle', async () => {
    await assertSameAsMainForSingleReadingPaths(mainServer, server, { numRuns: 1000 })
  })

  it('resolves guard rules no weaker than main for any path at build time', async () => {
    await assertNoWeakerThanMain(mainViteServer.build, build, { mainReading: mainKit.build, numRuns: 2000, examples })
  })

  it('resolves guard rules no weaker than main for any path in the server bundle', async () => {
    await assertNoWeakerThanMain(mainServer, server, { mainReading: mainKit.build, numRuns: 2000, examples })
  })
})
