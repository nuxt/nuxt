import { promises as fsp } from 'node:fs'
import type { Nuxt } from '@nuxt/schema'
import { join, resolve } from 'pathe'
import { joinURL } from 'ufo'
import type { Nitro, NitroConfig } from 'nitro/types'
import { addTemplate } from '@nuxt/kit'
import { defu } from 'defu'

import { createNormalizedRouteRulesRouter, isDynamicRouteRuleKey, mergeMethodRouteRulesRoutes, normalizeRouteRuleKey, normalizeRouteRuleLookupPath, resolveBuildId, resolveBuildTimestamp, toPayloadRouteRuleEntries } from '@nuxt/kit/internal'
import { relativeWithDot, usesNitroViteEnvironment } from './utils.ts'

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
    async function writeAppManifest (target?: 'public') {
      // Add pages prerendered but not covered by route rules
      const prerenderedRoutes = new Set<string>()
      if (nitro._prerenderedRoutes?.length) {
        const payloadSuffix = '/_payload.json'
        const caseSensitiveRouteRules = !!nuxt.options.router.options.caseSensitive
        const routeRulesMatcher = createNormalizedRouteRulesRouter(nitro.routing.routeRules.routes, nitro.options.baseURL, !caseSensitiveRouteRules)
        for (const route of nitro._prerenderedRoutes) {
          if (!route.error && route.route.endsWith(payloadSuffix)) {
            const url = route.route.slice(0, -payloadSuffix.length) || '/'
            const rules = defu({}, ...routeRulesMatcher.matchAll('', normalizeRouteRuleLookupPath(url, !caseSensitiveRouteRules)).reverse()) as Record<string, any>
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

      const dir = target === 'public'
        ? join(nitro.options.output.publicDir, manifestPrefix)
        : tempDir
      await fsp.mkdir(join(dir, 'meta'), { recursive: true })
      await fsp.writeFile(join(dir, 'latest.json'), JSON.stringify({ id, timestamp }))
      await fsp.writeFile(join(dir, `meta/${id}.json`), JSON.stringify(manifest))
      // in development the app builder watches this file, and its content does not change
      if (!nuxt.options.dev) {
        await fsp.writeFile(bundledManifest, JSON.stringify(manifest))
      }
    }
    // seed the manifest so `#app-manifest` resolves during bundling,
    // and refresh it after prerendering with the actual prerendered routes.
    // As a vite environment, nitro empties its output directory once the build
    // starts, so the final copy is emitted once public assets have been copied.
    nitro.hooks.hook('build:config', () => writeAppManifest())
    if (usesNitroViteEnvironment(nuxt)) {
      // nitro calls `build:config` while the Vite config is resolved, before the build cache is compared
      nuxt.options.vite.plugins.push({
        name: 'nuxt:app-manifest',
        apply: 'build',
        sharedDuringBuild: true,
        // left for the nitro environment, which is bundled once the prerendered routes are known
        configEnvironment: name => name === 'ssr' ? { build: { rolldownOptions: { external: ['#app-manifest'] } } } : undefined,
        buildApp: { order: 'pre', handler: () => writeAppManifest() },
      })
      nitro.hooks.hook('compiled', () => writeAppManifest('public'))
    }
    nitro.hooks.hook('prerender:done', () => writeAppManifest('public'))
  })
}

const PAYLOAD_RULE_KEYS = ['isr', 'cache', 'redirect', 'proxy', 'headers', 'cors']

/**
 * Add a `_payload.json` route rule (and a `_payload.js` one with Nuxt 4's `renderJsonPayloads: false`)
 * for every route that sets its own caching, redirect, proxy, headers or cors, or in development is
 * prerendered, so its payload URL resolves to the same server rules as the route. The Nuxt 4
 * renderer reads `ssr` for a payload from its URL, so on a Nuxt 4 host a route also gets one when
 * it sets an `ssr` value its payload URL does not match. A payload rule a key without a dynamic
 * segment derives takes no rules from a key with one.
 */
export function setupPayloadRouteRules (nuxt: Nuxt, options: { nuxt4Host?: boolean } = {}): void {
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
      const updatedRules: Record<string, Record<string, any>> = {}
      const generatedKeys: string[] = []
      const contributions: Array<[payloadKey: string, dynamic: boolean, defaults: Record<string, any>]> = []
      const previouslyGenerated = new Set(nuxt.options._payloadRouteRuleKeys)
      const payloadSuffixes = options.nuxt4Host && (nuxt.options.experimental as { renderJsonPayloads?: boolean }).renderJsonPayloads === false ? ['/_payload.json', '/_payload.js'] : ['/_payload.json']
      const fold = !nuxt.options.router.options.caseSensitive
      const routes = mergeMethodRouteRulesRoutes(nitro.routing.routeRules.routes)
      const matcher = createNormalizedRouteRulesRouter(routes, '', fold)
      const resolveRules = (path: string) => defu({}, ...matcher.matchAll('', normalizeRouteRuleLookupPath(path, fold)).reverse()) as Record<string, any>
      const values = new Map(routes.map(route => [route.route, route.data]))
      for (const suffix of payloadSuffixes) {
        // the most specific key goes first, so its rules take precedence for a payload key several keys lift onto
        for (const [payloadKey, route] of toPayloadRouteRuleEntries([...values.keys()], fold, 'any', suffix.slice(1)).reverse()) {
          if (route === '/__nuxt_error' || payloadKey === route || payloadSuffixes.some(other => route.endsWith(other))) { continue }
          const value = values.get(route)!
          const ssr = defu(value, resolveRules(route)).ssr !== false
          const keys = [...PAYLOAD_RULE_KEYS, ...nuxt.options.dev && ssr ? ['prerender'] : []].filter(key => key in value)
          if (!keys.length && (!options.nuxt4Host || ssr === (resolveRules(payloadKey).ssr !== false))) { continue }
          const defaults: Record<string, any> = options.nuxt4Host ? { ssr } : {}
          for (const key of keys) {
            defaults[key] = value[key]
          }
          contributions.push([payloadKey, isDynamicRouteRuleKey(route), defaults])
        }
      }
      const staticKeys = new Set(contributions.filter(([, dynamic]) => !dynamic).map(([payloadKey]) => normalizeRouteRuleKey(payloadKey, fold)))
      for (const [payloadKey, dynamic, defaults] of contributions) {
        // the server matches a payload key a static key derives, so it takes no rules from a dynamic key
        if (dynamic && staticKeys.has(normalizeRouteRuleKey(payloadKey, fold))) { continue }
        const authored = !previouslyGenerated.has(payloadKey) && (nitro.options.routeRules[payloadKey] !== undefined || updatedRules[payloadKey] !== undefined)
        updatedRules[payloadKey] = defu(nitro.options.routeRules[payloadKey], updatedRules[payloadKey], defaults)
        if (!authored) { generatedKeys.push(payloadKey) }
      }
      nuxt.options._payloadRouteRuleKeys = [...new Set(generatedKeys)]
      nuxt.options._dynamicPayloadRouteRuleKeys = nuxt.options._payloadRouteRuleKeys.filter(key => !staticKeys.has(normalizeRouteRuleKey(key, fold)))
      if (Object.keys(updatedRules).length === 0) { return }
      nitro.options.routeRules = { ...nitro.options.routeRules, ...updatedRules }
      nitro.routing.sync()
    }
    nitro.hooks.hook('build:before', addPayloadRouteRules)
    // the prerenderer is created from the nitro config, without the rules added at `build:before`
    nitro.hooks.hook('prerender:init', addPayloadRouteRules)
  })
}
