import type { Nuxt, NuxtPage, RouteRuleConfig } from '@nuxt/schema'

import { pageDiagnostics, writeRouteRules } from '@nuxt/kit/internal'
import { isEqual } from 'ohash'
import { vueRouterToRou3 } from 'unrouting'

/**
 * Merge the rules extracted from `defineRouteRules` into the route rules the build serves,
 * replacing the rules the previous call supplied.
 */
export function createInlineRouteRulesUpdater (nuxt: Nuxt) {
  let inlineRulesCache: Record<string, RouteRuleConfig> = {}
  // whether the payload generation derived the rules of each route as the app last wrote them
  const generated = new Map<string, boolean>()

  const commitPayloadRouteRules = (inlineRules: Record<string, RouteRuleConfig>) => {
    const generatedRoutes = new Set(nuxt.options._payloadRouteRuleKeys)
    for (const [route, wasGenerated] of generated) {
      if (wasGenerated) {
        generatedRoutes.add(route)
      }
    }
    generated.clear()
    for (const route in inlineRules) {
      generated.set(route, generatedRoutes.has(route))
      // a rule the app authors for a route the payload generation derived is the app's again
      generatedRoutes.delete(route)
    }
    nuxt.options._payloadRouteRuleKeys = [...generatedRoutes]
  }

  return async (pages: NuxtPage[]) => {
    const inlineRules = globRouteRulesFromPages(pages)
    if (isEqual(inlineRulesCache, inlineRules)) {
      return
    }
    commitPayloadRouteRules(inlineRules)
    await writeRouteRules(nuxt, 'app', inlineRules)
    inlineRulesCache = inlineRules
  }
}

export function globRouteRulesFromPages (pages: NuxtPage[]) {
  return collectRouteRulesFromPages(pages, {}, '')
}

function collectRouteRulesFromPages (
  pages: NuxtPage[],
  paths: Record<string, RouteRuleConfig>,
  prefix: string,
) {
  for (const page of pages) {
    const path = page.path.startsWith('/') ? page.path : prefix + page.path
    if (page.rules) {
      if (Object.keys(page.rules).length) {
        const { patterns, issues } = vueRouterToRou3(path, { collapse: true })
        if (issues.length) {
          for (const issue of issues) {
            pageDiagnostics.NUXT_B4016({ path, detail: issue.message })
          }
        } else {
          for (const pattern of patterns) {
            if (pattern in paths && !isEqual(paths[pattern], page.rules)) {
              pageDiagnostics.NUXT_B4017({ path, pattern })
            }
            paths[pattern] = page.rules
          }
        }
      }
      // remove rules to prevent exposing in build
      delete page.rules
    }
    if (page.children?.length) {
      collectRouteRulesFromPages(page.children, paths, path + '/')
    }
  }
  return paths
}

export function removePagesRules (routes: NuxtPage[]) {
  for (const route of routes) {
    delete route.rules
    if (route.children?.length) {
      removePagesRules(route.children)
    }
  }
}
