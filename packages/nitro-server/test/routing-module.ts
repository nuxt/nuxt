import { mkdtemp, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { pathToFileURL } from 'node:url'
import { join } from 'pathe'
import { resolveModulePath } from 'exsolve'
import type { createMatcherFromFind } from 'h3/rules'
import { compileRouteRules } from 'h3/rules/compiler'
import type { Nitro, NitroConfig } from 'nitro/types'

import { routeRulesRoutingPlugin } from '../src/route-rules.ts'
import type { RouteRulesRoutingOptions } from '../src/route-rules.ts'

const nitroPackage = resolveModulePath('nitro/package.json', { from: import.meta.url })

const ROUTE_RULE_HANDLERS = `data:text/javascript,${encodeURIComponent('export const cache = { handler: () => (event, next) => next() }')}`

export interface RoutingModule {
  findRouteRules: Parameters<typeof createMatcherFromFind>[0]
  setPayloadPathResolver: (resolver: (method: string, path: string) => string | undefined) => void
}

/** Generate `#nitro/virtual/routing` for `routeRules`, rewritten by `routeRulesRoutingPlugin`, and import it. */
export async function loadRouting (routeRules: NonNullable<NitroConfig['routeRules']>, baseURL = '/', options: Partial<RouteRulesRoutingOptions> = {}): Promise<RoutingModule> {
  const compileOptions = { runtimeRules: { cache: '#nitro/runtime/route-rule-handlers' }, baseURL, preMerge: true }
  const plugin = routeRulesRoutingPlugin(() => ({ options: { routeRules, baseURL } }) as Nitro, { fold: true, generatedPayloadKeys: () => [], ...options })
  const { code } = (await plugin.transform.handler(compileRouteRules(routeRules, compileOptions).toString(), '#nitro/virtual/routing'))!
  const file = join(await mkdtemp(join(tmpdir(), 'nuxt-route-rules-')), 'routing.mjs')
  await writeFile(file, code
    .replace(/from "(h3[^"]*)"/g, (_, id) => `from ${JSON.stringify(pathToFileURL(resolveModulePath(id, { from: nitroPackage })).href)}`)
    .replace(/from "#nitro\/runtime\/route-rule-handlers"/g, `from ${JSON.stringify(ROUTE_RULE_HANDLERS)}`))
  return import(pathToFileURL(file).href)
}
