import { promises as fsp } from 'node:fs'
import type { Nuxt } from '@nuxt/schema'
import { join, resolve } from 'pathe'
import { joinURL } from 'ufo'
import type { Nitro, NitroConfig } from 'nitropack/types'
import { addTemplate } from '@nuxt/kit'
import { defu } from 'defu'

import { createNormalizedRouteRulesRouter, resolveRouteRules } from './route-rules-utils.ts'
import { relativeWithDot } from './utils.ts'

/**
 * Serve the app manifest: the id of the build, and the routes prerendered without a
 * `prerender` route rule, which the client reads to tell which routes have a payload file.
 */
export function setupAppManifest (nuxt: Nuxt, nitroConfig: NitroConfig, options: { baseURL: string, typesDir: string }): void {
  const buildId = nuxt.options.runtimeConfig.app.buildId || nuxt.options.buildId
  nuxt.options.runtimeConfig.app = { ...nuxt.options.runtimeConfig.app, buildId }
  const buildTimestamp = Date.now()

  const manifestPrefix = joinURL(nuxt.options.app.buildAssetsDir, 'builds')
  const tempDir = join(nuxt.options.buildDir, 'manifest')

  nitroConfig.prerender ||= {}
  nitroConfig.prerender.ignore ||= []
  nitroConfig.prerender.ignore.push(joinURL(options.baseURL, manifestPrefix))

  nitroConfig.publicAssets!.unshift(
    // build manifest
    {
      dir: join(tempDir, 'meta'),
      maxAge: 31536000 /* 1 year */,
      baseURL: joinURL(manifestPrefix, 'meta'),
    },
    // latest build
    {
      dir: tempDir,
      maxAge: 1,
      baseURL: manifestPrefix,
    },
  )

  nuxt.options.alias['#app-manifest'] = join(tempDir, `meta/${buildId}.json`)

  // keeps the generated tsconfigs independent of the build id
  addTemplate({
    filename: 'types/app-manifest.d.ts',
    dependsOn: [],
    getContents: () => 'declare const manifest: { id: string, timestamp: number, prerendered: string[] }\nexport default manifest\n',
  })
  nuxt.hook('prepare:types', ({ tsConfig }) => {
    tsConfig.compilerOptions ||= {}
    tsConfig.compilerOptions.paths ||= {}
    tsConfig.compilerOptions.paths['#app-manifest'] = [relativeWithDot(options.typesDir, resolve(nuxt.options.buildDir, 'types/app-manifest'))]
  })

  // write stub manifest before build so external import of #app-manifest can be resolved
  if (!nuxt.options._prepare && !nuxt.options.dev) {
    nuxt.hook('build:before', async () => {
      await fsp.mkdir(join(tempDir, 'meta'), { recursive: true })
      await fsp.writeFile(join(tempDir, `meta/${buildId}.json`), JSON.stringify({
        id: buildId,
        timestamp: buildTimestamp,
        prerendered: [],
      }))
    })
  }

  nuxt.hook('nitro:config', (config) => {
    config.alias ||= {}
    config.alias['#app-manifest'] = join(tempDir, `meta/${buildId}.json`)
  })

  nuxt.hook('nitro:init', (nitro) => {
    nitro.hooks.hook('rollup:before', async (nitro) => {
      // Add pages prerendered but not covered by route rules
      const prerenderedRoutes = new Set<string>()
      const fold = !nuxt.options.router.options.caseSensitive
      const routeRulesMatcher = createNormalizedRouteRulesRouter(Object.entries(nitro.options.routeRules).map(([route, data]) => ({ route, data })), '', fold)
      if (nitro._prerenderedRoutes?.length) {
        const payloadSuffix = '/_payload.json'
        for (const route of nitro._prerenderedRoutes) {
          if (!route.error && route.route.endsWith(payloadSuffix)) {
            const url = route.route.slice(0, -payloadSuffix.length) || '/'
            const rules = resolveRouteRules(routeRulesMatcher, url, fold)
            if (!rules.prerender) {
              prerenderedRoutes.add(url)
            }
          }
        }
      }

      const manifest = {
        id: buildId,
        timestamp: buildTimestamp,
        prerendered: nuxt.options.dev ? [] : [...prerenderedRoutes].sort(),
      }

      await fsp.mkdir(join(tempDir, 'meta'), { recursive: true })
      await fsp.writeFile(join(tempDir, 'latest.json'), JSON.stringify({
        id: buildId,
        timestamp: buildTimestamp,
      }))
      await fsp.writeFile(join(tempDir, `meta/${buildId}.json`), JSON.stringify(manifest))
    })
  })
}

const CATCH_ALL_RE = /(?:\/\*\*(?::[^/]+)?|:\w+[*+])$/
const TRAILING_SLASHES_RE = /\/+$/
const PAYLOAD_RULE_KEYS = ['isr', 'cache', 'swr', 'redirect', 'proxy', 'headers', 'cors']

/**
 * Add a `_payload.json` route rule for every route that sets its own caching,
 * redirect, proxy, headers or cors, is rendered only on the client, or in development is
 * prerendered, so its payload URL resolves to the same server rules as the route.
 */
export function setupPayloadRouteRules (nuxt: Nuxt): void {
  if (nuxt.options.dev) {
    nuxt.hook('nitro:config', (nitroConfig) => {
      nitroConfig.prerender ||= {}
      nitroConfig.prerender.routes ||= []
      nitroConfig.routeRules ||= {}
      for (const route of nitroConfig.prerender.routes) {
        if (!route) { continue }
        nitroConfig.routeRules[route] = defu(nitroConfig.routeRules[route], { prerender: true })
      }
    })
  }
  nuxt.hook('nitro:init', (nitro) => {
    const addPayloadRouteRules = (nitro: Nitro) => {
      const generatedKeys: string[] = []
      const previouslyGenerated = new Set(nuxt.options._payloadRouteRuleKeys)
      const payloadSuffix = '/_payload.json'
      const fold = !nuxt.options.router.options.caseSensitive
      const routeRulesMatcher = createNormalizedRouteRulesRouter(Object.entries(nitro.options.routeRules).map(([route, data]) => ({ route, data })), '', fold)
      for (const [route, value] of Object.entries(nitro.options.routeRules)) {
        if (route !== '/__nuxt_error' && !CATCH_ALL_RE.test(route) && !route.endsWith(payloadSuffix)) {
          const payloadKey = route.replace(TRAILING_SLASHES_RE, '') + payloadSuffix
          const ssr = defu(value, resolveRouteRules(routeRulesMatcher, route, fold)).ssr !== false
          const setsRules = PAYLOAD_RULE_KEYS.some(key => key in value)
          if (!ssr && !setsRules && resolveRouteRules(routeRulesMatcher, payloadKey, fold).ssr === false) { continue }
          if (!ssr || setsRules || (value.prerender && nuxt.options.dev)) {
            const defaults = { ssr } as Record<string, any>
            for (const key of [...PAYLOAD_RULE_KEYS, ...nuxt.options.dev && ssr ? ['prerender'] : []]) {
              if (key in value) {
                defaults[key] = value[key as keyof typeof value]
              }
            }
            const authored = !previouslyGenerated.has(payloadKey) && nitro.options.routeRules[payloadKey] !== undefined
            nitro.options.routeRules[payloadKey] = defu(nitro.options.routeRules[payloadKey], defaults)
            if (!authored) { generatedKeys.push(payloadKey) }
          }
        }
      }
      nuxt.options._payloadRouteRuleKeys = generatedKeys
    }
    nitro.hooks.hook('build:before', addPayloadRouteRules)
    // the prerenderer is created from the nitro config, without the rules added at `build:before`
    nitro.hooks.hook('prerender:init', addPayloadRouteRules)
  })
}
