import { describe, it } from 'vitest'
import { defu } from 'defu'

import '../../nuxt/src/core/app.ts'
import { routeRulesTemplate } from '../../nuxt/src/core/templates.ts'
import { routeRulesMatching } from '../src/route-rules-matching.ts'
import { assertNoWeakerThanMain, assertSameAsMainForSingleReadingPaths, createMainEngine, createNuxt, evaluateClientRouteRules, withStarSegmentsAsParams } from '../../../test/route-rules-main.ts'
import { routeRulesMatching as mainRouteRulesMatching } from './route-rules-main-oracle/route-rules-matching.ts'
import { createNormalizedRouteRulesRouter, normalizeRouteRulePath, resolveRouteRulesRoutes } from './route-rules-main-oracle/route-rules-utils.ts'

type RouteRules = Record<string, Record<string, any>>

const mainEngine = createMainEngine(mainRouteRulesMatching, { _serverBuilder: { routeRulesMatching: mainRouteRulesMatching } })
const main = { build: withStarSegmentsAsParams(mainEngine.build), client: withStarSegmentsAsParams(mainEngine.client) }

const mainReading = withStarSegmentsAsParams((routeRules) => {
  const router = createNormalizedRouteRulesRouter(resolveRouteRulesRoutes(createNuxt(routeRules)), '', true)
  return path => defu({}, ...router.matchAll('', normalizeRouteRulePath(path, true)).reverse())
})

function build (routeRules: RouteRules) {
  const router = routeRulesMatching.createRouter(routeRulesMatching.resolvePageRoutes(routeRulesMatching.resolveRoutes(createNuxt(routeRules))), true)
  return (path: string) => routeRulesMatching.resolveRouteRules(router, path, true)
}

async function client (routeRules: RouteRules) {
  const nuxt = createNuxt(routeRules, {}, { _serverBuilder: { routeRulesMatching } })
  return evaluateClientRouteRules(await routeRulesTemplate.getContents!({ nuxt, app: undefined!, options: routeRulesTemplate.options! }))
}

const examples: Array<[RouteRules, string[]]> = [
  [{ '/en/:page': { appMiddleware: { auth: false } }, '/:locale/admin/**': { appMiddleware: { auth: true } } }, ['/en/admin%2Fusers']],
]

describe('route rule resolution compared with origin/main', () => {
  it('resolves the rules main resolves for a path with a single reading at build time', async () => {
    await assertSameAsMainForSingleReadingPaths(main.build, build, { numRuns: 1000 })
  })

  it('resolves the rules main resolves for a path with a single reading on the client', async () => {
    await assertSameAsMainForSingleReadingPaths(main.client, client, { numRuns: 1000 })
  })

  it('resolves guard rules no weaker than main for any path at build time', async () => {
    await assertNoWeakerThanMain(main.build, build, { mainReading, readings: true, numRuns: 2000, examples })
  })

  it('resolves guard rules no weaker than main for any path on the client', async () => {
    await assertNoWeakerThanMain(main.client, client, { mainReading, numRuns: 2000, examples })
  })
})
