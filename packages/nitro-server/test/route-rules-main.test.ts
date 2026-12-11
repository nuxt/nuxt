import { describe, it } from 'vitest'
import { getRouteRulesMatching } from '@nuxt/kit/internal'

import '../../nuxt/src/core/app.ts'
import { routeRulesTemplate } from '../../nuxt/src/core/templates.ts'
import { assertNoWeakerThanMain, assertSameAsMainForSingleReadingPaths, createNuxt, evaluateClientRouteRules, mainKit } from '../../../test/route-rules-main.ts'

type RouteRules = Record<string, Record<string, any>>

const nitroOptions = { _nitroMajor: 3 }

function build (routeRules: RouteRules) {
  const matching = getRouteRulesMatching(undefined)
  const router = matching.createRouter(matching.resolvePageRoutes(matching.resolveRoutes(createNuxt(routeRules, nitroOptions))), true)
  return (path: string) => matching.resolveRouteRules(router, path, true)
}

async function client (routeRules: RouteRules) {
  return evaluateClientRouteRules(await routeRulesTemplate.getContents!({ nuxt: createNuxt(routeRules, nitroOptions), app: undefined!, options: routeRulesTemplate.options! }))
}

const examples: Array<[RouteRules, string[]]> = [
  [{ '/en/:page': { appMiddleware: { auth: false } }, '/:locale/admin/**': { appMiddleware: { auth: true } } }, ['/en/admin%2Fusers']],
]

describe('route rule resolution compared with origin/main', () => {
  it('resolves the rules main resolves for a path with a single reading at build time', async () => {
    await assertSameAsMainForSingleReadingPaths(mainKit.build, build, { numRuns: 1000 })
  })

  it('resolves the rules main resolves for a path with a single reading on the client', async () => {
    await assertSameAsMainForSingleReadingPaths(mainKit.client, client, { numRuns: 1000 })
  })

  it('resolves guard rules no weaker than main for any path at build time', async () => {
    await assertNoWeakerThanMain(mainKit.build, build, { mainReading: mainKit.build, readings: true, numRuns: 2000, examples })
  })

  it('resolves guard rules no weaker than main for any path on the client', async () => {
    await assertNoWeakerThanMain(mainKit.client, client, { mainReading: mainKit.build, numRuns: 2000, examples })
  })
})
