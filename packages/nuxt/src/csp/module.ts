import { createHash } from 'node:crypto'
import { resolve } from 'pathe'
import escapeRE from 'escape-string-regexp'
import { withTrailingSlash, withoutLeadingSlash } from 'ufo'
import { addPlugin, addRsbuildPlugin, addRspackPlugin, addVitePlugin, addWebpackPlugin, defineNuxtModule, setBuildOutput } from '@nuxt/kit'
import { addClientBuildState, assignCspRouteRuleIds, buildDiagnostics, compileCspRendererConfig, waitForClientBuild } from '@nuxt/kit/internal'
import type { CSPHashAlgorithm, Nuxt } from '@nuxt/schema'

import { distDir } from '../dirs.ts'
import { getCspViolationHint } from './runtime/format-violation.ts'
import type { CspViolationDetail } from './runtime/format-violation.ts'

const SRI_ASSET_RE = /\.(?:[cm]?js|css)$/i

function hashAsset (algorithm: CSPHashAlgorithm, content: string | Uint8Array): string {
  return `${algorithm}-${createHash(algorithm).update(content).digest('base64')}`
}

const initializedCsp = new WeakSet<Nuxt>()

/** Register CSP build plugins and route-rule marker hooks once CSP is enabled for `nuxt`. */
export function ensureCspSetup (nuxt: Nuxt): boolean {
  if (initializedCsp.has(nuxt)) { return true }
  const csp = compileCspRendererConfig(nuxt)
  if (!csp.enabled) {
    return false
  }
  initializedCsp.add(nuxt)
  setupCsp(nuxt, csp)
  return true
}

export default defineNuxtModule({
  meta: {
    name: 'nuxt:csp',
  },
  setup (_, nuxt) {
    if (!ensureCspSetup(nuxt) && nuxt.options.experimental.inlineRouteRules) {
      nuxt.hook('build:before', () => { ensureCspSetup(nuxt) })
    }
  },
})

function setupCsp (nuxt: Nuxt, csp: ReturnType<typeof compileCspRendererConfig>): void {
  const runtimeDir = resolve(distDir, 'csp/runtime')

  assignCspRouteRuleIds(nuxt)
  nuxt.hook('modules:done', () => {
    assignCspRouteRuleIds(nuxt)
  })
  nuxt.hook('nitro:init', (nitro) => {
    const rules = (nitro.options as { routeRules?: Record<string, Record<string, any>> }).routeRules
    if (rules) {
      assignCspRouteRuleIds(nuxt, rules)
      ;(nitro as { routing?: { sync?: () => void } }).routing?.sync?.()
    }
  })

  if (nuxt.options.dev && !nuxt.options.test) {
    addPlugin({ src: resolve(runtimeDir, 'dev-violations.client'), _skipTypes: true })
    const seenServerViolations = new Set<string>()
    nuxt.hook('vite:serverCreated', (server) => {
      server.ws.on('nuxt:csp:violation', (data: unknown) => {
        if (!data || typeof data !== 'object') { return }
        const detail = data as CspViolationDetail
        if (typeof detail.effectiveDirective !== 'string' || typeof detail.blockedURI !== 'string') { return }
        const key = `${detail.effectiveDirective}|${detail.blockedURI}|${detail.sourceFile || ''}|${detail.lineNumber || 0}`
        if (seenServerViolations.has(key)) { return }
        seenServerViolations.add(key)
        const location = detail.sourceFile
          ? `${detail.sourceFile}${detail.lineNumber ? `:${detail.lineNumber}${detail.columnNumber ? `:${detail.columnNumber}` : ''}` : ''}`
          : undefined
        buildDiagnostics.NUXT_B1042({
          directive: detail.effectiveDirective || 'default-src',
          blocked: detail.blockedURI || 'inline',
          location,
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
    addPlugin({ src: resolve(runtimeDir, 'webpack-nonce.client'), _skipTypes: true })
  }

  if (csp.hasSri && !nuxt.options.dev) {
    const algorithm: CSPHashAlgorithm = (nuxt.options.csp && nuxt.options.csp.sri)
      ? nuxt.options.csp.sri.algorithm
      : 'sha384'
    const buildAssetsDir = withTrailingSlash(withoutLeadingSlash(nuxt.options.app.buildAssetsDir))
    const BASE_RE = new RegExp(`^${escapeRE(buildAssetsDir)}`)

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

    if (nuxt.options.builder === '@nuxt/vite-builder') {
      addVitePlugin({
        name: 'nuxt:csp-sri',
        applyToEnvironment: env => env.name === 'client',
        // `writeBundle` runs after every `generateBundle` plugin has finished mutating chunk/asset bytes.
        writeBundle (_options, bundle) {
          const hashes: Record<string, string> = {}
          for (const item of Object.values(bundle)) {
            if (!SRI_ASSET_RE.test(item.fileName)) { continue }
            const key = item.fileName.replace(BASE_RE, '')
            const content = item.type === 'chunk' ? item.code : item.source
            hashes[key] = hashAsset(algorithm, content)
          }
          clientSriHashes = hashes
          finalizedSriHashes = undefined
        },
      })
    } else if (nuxt.options.builder === '@nuxt/rsbuild-builder') {
      addRsbuildPlugin({
        name: 'nuxt:csp-sri',
        setup (api) {
          api.processAssets({ stage: 'report', environments: ['client'] }, ({ assets }) => {
            const hashes: Record<string, string> = {}
            for (const [name, source] of Object.entries(assets)) {
              if (!SRI_ASSET_RE.test(name)) { continue }
              const key = name.replace(BASE_RE, '')
              const content = typeof source.buffer === 'function' ? source.buffer() : source.source()
              hashes[key] = hashAsset(algorithm, content)
            }
            clientSriHashes = hashes
            finalizedSriHashes = undefined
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
              const hashes: Record<string, string> = {}
              for (const asset of compilation.getAssets()) {
                if (!SRI_ASSET_RE.test(asset.name)) { continue }
                const key = asset.name.replace(BASE_RE, '')
                const content = typeof asset.source.buffer === 'function' ? asset.source.buffer() : asset.source.source()
                hashes[key] = hashAsset(algorithm, content)
              }
              clientSriHashes = hashes
              finalizedSriHashes = undefined
            })
          })
        },
      })
      addWebpackPlugin(createWebpackSriPlugin(), { client: true, server: false, dev: false })
      addRspackPlugin(createWebpackSriPlugin(), { client: true, server: false, dev: false })
    }
  }
}
