import { promises as fsp } from 'node:fs'
import type { Nuxt } from '@nuxt/schema'
import { join, resolve } from 'pathe'
import { joinURL } from 'ufo'
import type { Nitro, NitroConfig } from 'nitropack/types'
import { addTemplate } from '@nuxt/kit'
import { isDynamicRouteRuleKey, normalizeRouteRuleKey, resolveBuildId, resolveBuildTimestamp, toPayloadRouteRuleEntries } from '@nuxt/kit/internal'
import { defu } from 'defu'
import { compareRoutes } from 'rou3'

import { createNormalizedRouteRulesRouter, resolveRouteRules } from './route-rules-utils.ts'
import { relativeWithDot } from './utils.ts'

/**
 * Serve the app manifest: the id of the build, and the routes prerendered without a
 * `prerender` route rule, which the client reads to tell which routes have a payload file.
 */
export function setupAppManifest (nuxt: Nuxt, nitroConfig: NitroConfig, options: { baseURL: string, typesDir: string }): void {
  nuxt.options.runtimeConfig.app = { ...nuxt.options.runtimeConfig.app, buildId: resolveBuildId(nuxt) }

  const manifestPrefix = joinURL(nuxt.options.app.buildAssetsDir, 'builds')
  const tempDir = join(nuxt.options.buildDir, 'manifest')
  const bundledManifest = join(nuxt.options.buildDir, 'app-manifest.json')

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

  nuxt.options.alias['#app-manifest'] = bundledManifest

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

  // write stub manifest before build so the app builder can resolve #app-manifest
  if (!nuxt.options._prepare) {
    nuxt.hook('build:before', async () => {
      const manifest = JSON.stringify({
        id: resolveBuildId(nuxt),
        timestamp: resolveBuildTimestamp(nuxt),
        prerendered: [],
      })
      await fsp.mkdir(join(tempDir, 'meta'), { recursive: true })
      await fsp.writeFile(join(tempDir, `meta/${resolveBuildId(nuxt)}.json`), manifest)
      await fsp.writeFile(bundledManifest, manifest)
    })
  }

  nuxt.hook('nitro:config', (config) => {
    config.alias ||= {}
    config.alias['#app-manifest'] = bundledManifest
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

      // read here, as they change when the build cache cannot be used
      const id = resolveBuildId(nuxt)
      const timestamp = resolveBuildTimestamp(nuxt)
      const manifest = {
        id,
        timestamp,
        prerendered: nuxt.options.dev ? [] : [...prerenderedRoutes].sort(),
      }

      await fsp.mkdir(join(tempDir, 'meta'), { recursive: true })
      await fsp.writeFile(join(tempDir, 'latest.json'), JSON.stringify({ id, timestamp }))
      await fsp.writeFile(join(tempDir, `meta/${id}.json`), JSON.stringify(manifest))
      // in development the app builder watches this file, and its content does not change
      if (!nuxt.options.dev) {
        await fsp.writeFile(bundledManifest, JSON.stringify(manifest))
      }
    })
  })
}

const PAYLOAD_RULE_KEYS = ['isr', 'cache', 'swr', 'redirect', 'proxy', 'headers', 'cors']

/**
 * Add a `_payload.json` route rule for every route that sets its own caching, redirect, proxy,
 * headers or cors, or in development is prerendered, so its payload URL carries the same rules
 * for build output and the prerenderer. A payload rule a key without a dynamic segment derives
 * takes no rules from a key with one.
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
      const contributions: Array<[payloadKey: string, dynamic: boolean, defaults: Record<string, any>]> = []
      const previouslyGenerated = new Set(nuxt.options._payloadRouteRuleKeys)
      const fold = !nuxt.options.router.options.caseSensitive
      const routeRulesMatcher = createNormalizedRouteRulesRouter(Object.entries(nitro.options.routeRules).map(([route, data]) => ({ route, data })), '', fold)
      const routeRules = { ...nitro.options.routeRules }
      // the most specific key goes first, so its rules take precedence for a payload key several keys lift onto
      for (const [payloadKey, route] of toPayloadRouteRuleEntries(Object.keys(routeRules), fold, 'segment', undefined, compareRoutes).reverse()) {
        if (route === '/__nuxt_error' || payloadKey === route) { continue }
        const value = routeRules[route]!
        const ssr = defu(value, resolveRouteRules(routeRulesMatcher, route, fold)).ssr !== false
        const keys = [...PAYLOAD_RULE_KEYS, ...nuxt.options.dev && ssr ? ['prerender'] : []].filter(key => value[key as keyof typeof value] !== undefined)
        if (!keys.length) { continue }
        const defaults: Record<string, any> = {}
        for (const key of keys) {
          defaults[key] = value[key as keyof typeof value]
        }
        contributions.push([payloadKey, isDynamicRouteRuleKey(route), defaults])
      }
      const staticKeys = new Set(contributions.filter(([, dynamic]) => !dynamic).map(([payloadKey]) => normalizeRouteRuleKey(payloadKey, fold)))
      for (const [payloadKey, dynamic, defaults] of contributions) {
        // the server matches a payload key a static key derives, so it takes no rules from a dynamic key
        if (dynamic && staticKeys.has(normalizeRouteRuleKey(payloadKey, fold))) { continue }
        const authored = !previouslyGenerated.has(payloadKey) && nitro.options.routeRules[payloadKey] !== undefined
        nitro.options.routeRules[payloadKey] = defu(nitro.options.routeRules[payloadKey], defaults)
        if (!authored) { generatedKeys.push(payloadKey) }
      }
      nuxt.options._payloadRouteRuleKeys = [...new Set(generatedKeys)]
      nuxt.options._dynamicPayloadRouteRuleKeys = nuxt.options._payloadRouteRuleKeys.filter(key => !staticKeys.has(normalizeRouteRuleKey(key, fold)))
    }
    nitro.hooks.hook('build:before', addPayloadRouteRules)
    // the prerenderer is created from the nitro config, without the rules added at `build:before`
    nitro.hooks.hook('prerender:init', addPayloadRouteRules)
  })
}
