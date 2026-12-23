import { createHash } from 'node:crypto'
import { resolve } from 'pathe'
import { addPlugin, addRsbuildPlugin, addRspackPlugin, addVitePlugin, addWebpackPlugin, resolvePath, setBuildOutput, tryUseNitro } from '@nuxt/kit'
import { addClientBuildState, assignCspRouteRuleIds, buildDiagnostics, resolveCspRendererConfig, resolveSriHashKey, waitForClientBuild } from '@nuxt/kit/internal'
import type { CspRendererConfig } from '@nuxt/kit/internal'
import type { CSPHashAlgorithm, Nuxt, NuxtPlugin } from '@nuxt/schema'

import { distDir } from '../dirs.ts'
import { getCspViolationHint, getCspViolationLocation } from './runtime/format-violation.ts'
import type { CspViolationDetail } from './runtime/format-violation.ts'

const SRI_ASSET_RE = /\.(?:[cm]?js|css)$/i

/** Configure built-in CSP, SRI, and route-rule markers after modules have resolved. Registers nothing while CSP is disabled. */
export function setupCsp (nuxt: Nuxt): void {
  const csp = resolveCspRendererConfig(nuxt)
  if (csp.enabled) {
    registerCsp(nuxt, csp)
    return
  }
  // a route rule can still enable CSP, from `nitro:config` or inline in a page, once the app has resolved its plugins
  nuxt.hooks.hookOnce('app:templates', async (app) => {
    const resolved = resolveCspRendererConfig(nuxt)
    if (resolved.enabled) {
      for (const plugin of registerCsp(nuxt, resolved)) {
        app.plugins.push({ ...plugin, src: await resolvePath(plugin.src) })
      }
    }
  })
}

function registerCsp (nuxt: Nuxt, csp: CspRendererConfig): NuxtPlugin[] {
  const runtimeDir = resolve(distDir, 'csp/runtime')
  const plugins: NuxtPlugin[] = []

  assignCspRouteRuleIds(nuxt)
  const assignNitroRuleIds = (nitro: { options: unknown }) => {
    const rules = (nitro.options as { routeRules?: Record<string, Record<string, any>> }).routeRules
    if (rules) {
      assignCspRouteRuleIds(nuxt, rules)
      ;(nitro as { routing?: { sync?: () => void } }).routing?.sync?.()
    }
  }
  const nitro = tryUseNitro()
  if (nitro) {
    assignNitroRuleIds(nitro)
  } else {
    nuxt.hook('nitro:init', assignNitroRuleIds)
  }

  if (nuxt.options.dev && !nuxt.options.test) {
    plugins.push(addPlugin({ src: resolve(runtimeDir, 'dev-violations.client'), _skipTypes: true }))
    const seenServerViolations = new Set<string>()
    nuxt.hook('vite:serverCreated', (server) => {
      server.ws.on('nuxt:csp:violation', (data: unknown) => {
        if (!data || typeof data !== 'object') { return }
        const detail = data as CspViolationDetail
        if (typeof detail.effectiveDirective !== 'string' || typeof detail.blockedURI !== 'string') { return }
        const key = `${detail.effectiveDirective}|${detail.blockedURI}|${detail.sourceFile || ''}|${detail.lineNumber || 0}`
        if (seenServerViolations.has(key)) { return }
        seenServerViolations.add(key)
        buildDiagnostics.NUXT_B1042({
          directive: detail.effectiveDirective || 'default-src',
          blocked: detail.blockedURI || 'inline',
          location: getCspViolationLocation(detail),
          reportOnly: detail.disposition === 'report',
          hint: getCspViolationHint(detail),
        })
      })
    })
  }

  if (csp.hasNonce && (
    nuxt.options.builder === '@nuxt/webpack-builder'
    || nuxt.options.builder === '@nuxt/rspack-builder'
    || nuxt.options.builder === '@nuxt/rsbuild-builder'
  )) {
    plugins.push(addPlugin({ src: resolve(runtimeDir, 'webpack-nonce.client'), _skipTypes: true }))
  }

  if (nuxt.options.dev) {
    // an `eval-*` devtool runs every module through `eval()`, which the policy blocks
    const withoutEvalDevtool = (configs: Array<{ name?: string, devtool?: unknown }>) => {
      for (const config of configs) {
        if (config.name === 'client' && typeof config.devtool === 'string' && config.devtool.startsWith('eval-')) {
          config.devtool = config.devtool.slice('eval-'.length)
        }
      }
    }
    nuxt.hook('webpack:config', withoutEvalDevtool)
    nuxt.hook('rspack:config', withoutEvalDevtool)
  }

  if (csp.hasSri) {
    const algorithm: CSPHashAlgorithm = (nuxt.options.csp && nuxt.options.csp.sri)
      ? nuxt.options.csp.sri.algorithm
      : 'sha384'

    let clientSriHashes: Record<string, string> = {}
    let finalizedSriHashes: Promise<string> | undefined

    addClientBuildState<Record<string, string>>('sri-hashes', {
      save: () => clientSriHashes,
      restore: (saved) => {
        if (saved) {
          clientSriHashes = saved
          finalizedSriHashes = undefined
        }
      },
    }, nuxt)

    setBuildOutput('sriHashes', () => finalizedSriHashes ??= waitForClientBuild(nuxt).then(async () => {
      const merged = { ...clientSriHashes }
      await nuxt.callHook('csp:sriHashes', merged)
      return `export default ${JSON.stringify(merged)}`
    }), nuxt)

    const recordHashes = (assets: Iterable<{ key: string, content: () => string | Uint8Array }>) => {
      const hashes: Record<string, string> = {}
      for (const { key, content } of assets) {
        if (SRI_ASSET_RE.test(key)) {
          hashes[key] = `${algorithm}-${createHash(algorithm).update(content()).digest('base64')}`
        }
      }
      clientSriHashes = hashes
      finalizedSriHashes = undefined
    }
    const sourceContent = (source: { buffer?: () => Uint8Array, source: () => string | Uint8Array }) => () => typeof source.buffer === 'function' ? source.buffer() : source.source()

    if (nuxt.options.builder === '@nuxt/vite-builder') {
      addVitePlugin({
        name: 'nuxt:csp-sri',
        applyToEnvironment: env => env.name === 'client',
        // `writeBundle` runs after every `generateBundle` plugin has finished mutating chunk/asset bytes.
        writeBundle (_options, bundle) {
          recordHashes(Object.values(bundle).map(item => ({ key: resolveSriHashKey(nuxt, item.fileName), content: () => item.type === 'chunk' ? item.code : item.source })))
        },
      })
    // the other builders name client assets relative to `buildAssetsDir` already
    } else if (nuxt.options.builder === '@nuxt/rsbuild-builder') {
      addRsbuildPlugin({
        name: 'nuxt:csp-sri',
        setup (api) {
          api.processAssets({ stage: 'report', environments: ['client'] }, ({ assets }) => {
            recordHashes(Object.entries(assets).map(([key, source]) => ({ key, content: sourceContent(source) })))
          })
        },
      })
    } else {
      const createWebpackSriPlugin = () => ({
        apply (compiler: any) {
          if (compiler.options.name !== 'client') { return }
          compiler.hooks.thisCompilation.tap('nuxt:csp-sri', (compilation: any) => {
            const stage = compiler.webpack?.Compilation?.PROCESS_ASSETS_STAGE_REPORT ?? 5000
            compilation.hooks.processAssets.tap({ name: 'nuxt:csp-sri', stage }, () => {
              recordHashes(compilation.getAssets().map((asset: any) => ({ key: asset.name, content: sourceContent(asset.source) })))
            })
          })
        },
      })
      addWebpackPlugin(createWebpackSriPlugin(), { client: true, server: false, dev: false })
      addRspackPlugin(createWebpackSriPlugin(), { client: true, server: false, dev: false })
    }
  }

  return plugins
}
