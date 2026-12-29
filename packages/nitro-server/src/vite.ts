import { createHash, randomBytes } from 'node:crypto'
import { existsSync } from 'node:fs'
import { readFile, readdir, writeFile } from 'node:fs/promises'
import type { IncomingMessage, ServerResponse } from 'node:http'
import process from 'node:process'
import { dirname, isAbsolute, join, normalize, relative, resolve } from 'pathe'
import { addVitePlugin, createIsIgnored } from '@nuxt/kit'
import { joinURL, withBase, withoutTrailingSlash } from 'ufo'
import type { BuildEnvironment, Connect, DevEnvironment, ResolvedConfig, ViteDevServer, Plugin as VitePlugin } from 'vite'
import { resolveModulePath } from 'exsolve'
import { hash } from 'ohash'
import { nitro as nitroPlugin } from 'nitro/vite'
import escapeRE from 'escape-string-regexp'

import type { Nitro } from 'nitro/types'
import type { Nuxt, NuxtBuildOutputs } from '@nuxt/schema'

import { IS_CSS_RE, applyForNuxtCommand, collectDevCss, getNativeRuntimeApi, isInsideNodeModules, isWithinDir, resolveGlobalCss } from '@nuxt/kit/internal'
import type { NuxtServerRuntime } from '@nuxt/kit/internal'

import { distDir, getServerReplacements, linkStaticDist } from './utils.ts'
import { NitroNativeRuntimePlugin } from './native-runtime.ts'
import { applyEdits } from './sourcemap.ts'
import type { CodeEdit } from './sourcemap.ts'

const DEV_CLIENT_CSS_EVENT = 'nuxt:dev-client-css'
const DEV_CLIENT_CSS_SEED = 'nuxt:dev-client-css:seed'
const DEV_ASSETS_404_ID = '#internal/nuxt/dev-assets-404'
const DEV_ASSETS_404_HEADER = 'x-nuxt-dev-assets-404'

/**
 * Set up Nitro as a Vite environment using the `nitro/vite` plugin.
 */
export function setupNitroViteEnvironment (nuxt: Nuxt & { _nitro?: Nitro }, nitro: Nitro, serverRuntime: NuxtServerRuntime): void {
  addVitePlugin(NuxtBuildOutputsPlugin(nuxt, serverRuntime))
  addVitePlugin(NitroVirtualBridge(nuxt, nitro))
  addVitePlugin(applyForNuxtCommand(nuxt, NitroDefinePlugin(nuxt)))

  // `nitro/vite` calls `build:before` before it derives its bundler config,
  // which is where the legacy path calls `nitro:build:before`: consumers use it
  // to adjust nitro options and to collect the build cache.
  nitro.hooks.hook('build:before', () => nuxt.callHook('nitro:build:before', nitro))

  // In dev, feed the CSS the ssr graph has loaded to `@nuxt/nitro-server`'s
  // `dev-client-css` middleware. `devClientCssPlugin` (registered at the root,
  // not via `addVitePlugin`, so its `configureServer` hook runs in the main
  // process) pushes the derived set to the module-runner workers over their
  // env hot channels whenever the graph gains a CSS module. The worker caches
  // the latest set and serves it, unioned with the globally-registered CSS.
  if (nuxt.options.dev) {
    nitro.options.plugins.push(resolve(distDir, 'runtime/plugins/dev-ssr-sourcemap'))

    nuxt.options.vite.plugins.push(DeferredNitroAppPlugin(), NitroDevExternalsPlugin(nuxt, nitro), NitroNativeRuntimePlugin(nuxt))
    nuxt.options.vite.plugins.push(DevClientCssPlugin(nuxt))

    const globalCssCode = JSON.stringify(resolveGlobalCss(nuxt).map(e => e.url))
    // The virtual is evaluated once per importer in the ssr runner, so the
    // cache lives on a worker-scoped `globalThis` property shared across those
    // instances rather than a module-local binding. On eval the worker asks
    // for a seed, so a freshly (re)started runner picks up the CSS the graph
    // already holds without waiting for a new transform.
    nitro.options.virtual['#internal/nuxt/dev-client-css'] = () => [
      `const globalCss = ${globalCssCode}`,
      `const store = (globalThis.__nuxtDevClientCss__ ??= { css: null })`,
      `if (import.meta.hot) {`,
      `  import.meta.hot.on(${JSON.stringify(DEV_CLIENT_CSS_EVENT)}, (css) => { store.css = css || [] })`,
      `  import.meta.hot.send(${JSON.stringify(DEV_CLIENT_CSS_SEED)})`,
      `}`,
      // the pushed set already includes the global CSS, deduplicated against
      // the ssr graph; `globalCss` only covers the window before the first push
      'export function getDevClientCss () {',
      '  return [...new Set(store.css ?? globalCss)]',
      '}',
    ].join('\n')
  }

  // `devServer.cors` covers the requests Vite serves unless the project configures Vite's own CORS
  const devServerCors = nuxt.options.dev && nuxt.options.vite.server?.cors === undefined
  const devAssets404Token = randomBytes(16).toString('hex')

  if (nuxt.options.dev) {
    // Registered as middleware so `nitro/vite` does not match `buildAssetsDir` as a
    // server route before Vite handles the request.
    if (nuxt.options.app.buildAssetsDir !== '/') {
      nitro.options.virtual[DEV_ASSETS_404_ID] = () => [
        `import { createDevAssets404Handler } from ${JSON.stringify(resolve(distDir, 'runtime/handlers/dev-assets-404'))}`,
        `export default createDevAssets404Handler(${devServerCors ? JSON.stringify(devAssets404Token) : ''})`,
      ].join('\n')
      nitro.options.handlers.unshift({
        route: joinURL(nuxt.options.app.buildAssetsDir, '**'),
        middleware: true,
        handler: DEV_ASSETS_404_ID,
      })
    }
  }
  const nitroPlugins = nitroPlugin({
    // reuse the Nitro instance we have created
    _nitro: nitro,
    services: {
      ssr: nuxt.options.vite.nitro?.services?.ssr ?? {
        entry: resolveModulePath(resolve(distDir, 'runtime/handlers/renderer'), {
          extensions: ['.ts', '.mjs', '.js'],
        }),
      },
    },
  }).map(plugin => applyForNuxtCommand(nuxt, plugin))
  nuxt.options.vite.plugins.push(devServerCors ? ViteCorsPlugin(nuxt, nitro, nitroPlugins, devAssets404Token) : nitroPlugins)

  if (nuxt.options.dev) {
    nuxt.hook('vite:serverCreated', async (viteServer) => {
      const { toFetchHandler } = await import('srvx/node')
      // `@vite/client`, `@vite/env` and `@react-refresh` are served from the
      // root of the dev server rather than from under Vite's base, so they
      // need the prefix dropped before Vite's own middlewares run.
      const buildAssetsDir = nuxt.options.app.buildAssetsDir
      const buildAssetsPrefix = escapeRE(buildAssetsDir.replace(/\/+$/, ''))
      const VITE_ROOT_ASSET_RE = new RegExp(`^${buildAssetsPrefix}\\/(@vite\\/(?:client|env)|@react-refresh)(?:\\?|$|\\/)`)
      viteServer.middlewares.use((req, _res, next) => {
        if (req.url && VITE_ROOT_ASSET_RE.test(req.url)) {
          req.url = '/' + req.url.slice(buildAssetsDir.length).replace(/^\/+/, '')
        }
        next()
      })

      // expose vite server to nuxt/cli
      nuxt.server = {
        handler: viteServer.middlewares,
        fetch: toFetchHandler(viteServer.middlewares),
        reload: () => viteServer.restart(),
        close: () => viteServer.close(),
      }
    })
  }

  if (!nuxt.options.dev) {
    // runs after public assets are copied and routes are prerendered, and
    // before the public asset manifest is generated
    nitro.hooks.hook('vite:compile:before', () => nuxt.callHook('nitro:build:public-assets', nitro))
    nitro.hooks.hook('compiled', async () => {
      if (nitro.options.static) {
        await linkStaticDist(nuxt.options.rootDir, nitro.options.output.publicDir)
      }
    })
  }
}

const VIRTUAL_PREFIX = '\0nuxt-build-output:'
const VIRTUAL_PREFIX_RE = new RegExp(`^${escapeRE(VIRTUAL_PREFIX)}`)
const NITRO_VIRTUAL_PREFIX = '\0nuxt-nitro-virtual:'
const NITRO_VIRTUAL_PREFIX_RE = new RegExp(`^${escapeRE(NITRO_VIRTUAL_PREFIX)}`)

/**
 * Build outputs whose value is not final until the ssr environment's own
 * `generateBundle` has run: `SSRStylesPlugin` emits the per-component style
 * chunks and (via `build:manifest`) collects entry ids and suppresses CSS
 * links only at that point, so resolving these in `load()` would lock in stub
 * values. (`build:manifest` cannot fire any earlier: it consumes data that the
 * ssr env's `transform`/`renderChunk` hooks produce.)
 *
 * In a production build `load()` emits a unique string-literal sentinel, which
 * is substituted with the final provider value in the ssr env's
 * `generateBundle`. The sentinel is a string literal so neither Vite's
 * minifier nor Nitro's subsequent inline-and-minify pass can rename or
 * tree-shake it before the substitution runs. A check on its truthiness is
 * still folded as though the value were a non-empty string, so a deferred value
 * that can be falsy must not be checked that way. Because the sentinel sits in
 * expression position, deferred providers must produce a module body of
 * exactly the form `export default <expression>`; the
 * substitution inlines the expression, parenthesised, in its place. A provider
 * may append `export const <name> = <expression>` statements for the named
 * exports declared in `DEFERRED_NAMED_EXPORTS`; each gets its own sentinel and
 * resolves to `undefined` when the provider omits it. A provider with named
 * exports may omit the default export, which then resolves to `undefined`.
 *
 * `entryChunkName` is deferred because `StableEntryPlugin` finalises it in the
 * client env's `writeBundle` and its provider waits for the client build, so
 * resolving it in `load()` would hold the ssr module graph until then. It is
 * listed in `DEFERRED_WHILE_PENDING`, so the synchronous `undefined` returned
 * when no import map is in use is inlined, and the renderer's `entryFileName`
 * check is kept.
 *
 * `ssrStyles` is deferred because the ssr environment cannot import its own
 * emitted `styles.mjs`; `SSRStylesPlugin` exposes the styles map as a code
 * string referencing the per-component style chunks by output-relative paths,
 * which we inline into the ssr entry where those paths resolve.
 */
const DEFERRED_KEYS = new Set<keyof NuxtBuildOutputs>(['clientManifest', 'clientPrecomputed', 'entryChunkName', 'entryIds', 'ssrStyles'])

/**
 * Deferred build outputs whose provider returns its final value synchronously
 * once nothing is left to wait for. Such a value is inlined in `load()`, and only
 * a pending one is deferred.
 */
const DEFERRED_WHILE_PENDING = new Set<keyof NuxtBuildOutputs>(['entryChunkName'])

/**
 * Named exports a deferred build output provides. Each one gets its own
 * sentinel, and the provider supplies it with an
 * `export const <name> = <expression>` statement.
 */
const DEFERRED_NAMED_EXPORTS: Partial<Record<keyof NuxtBuildOutputs, readonly string[]>> = {
  entryChunkName: ['entryFileName'],
  ssrStyles: ['inlinedCSS', 'styleDeps'],
}

/**
 * Sentinels carry a per-build random tag so that they cannot collide with a
 * string that appears in application code: substitution rewrites every
 * occurrence it finds and fails the build on any it cannot resolve, so a
 * guessable token would let user code be silently rewritten or break the build.
 */
function createSentinels () {
  const tag = randomBytes(8).toString('hex')
  return {
    sentinel: (specifier: string, name?: string) => `__NUXT_BUILD_OUTPUT_${tag}__${specifier.replace(/\W/g, '_')}${name ? `__${name}` : ''}__`,
    /**
     * Matches a sentinel string literal in an emitted chunk. The quote
     * character is captured rather than assumed: the chunk has already been
     * through the minifier by the time substitution runs, and minifiers are
     * free to re-quote string literals (oxc emits backticks).
     */
    literalRE: new RegExp(`(["'\`])(__NUXT_BUILD_OUTPUT_${tag}__\\w+__)\\1`, 'g'),
    anyRE: new RegExp(`__NUXT_BUILD_OUTPUT_${tag}__\\w+__`),
  }
}

const NAMED_EXPORT_RE = /\nexport const (\w+) = /

/**
 * Split a deferred provider's module body into the expression for its default
 * export and one for each of its named exports.
 */
async function getDeferredExpressions (nuxt: Nuxt, key: keyof NuxtBuildOutputs): Promise<Map<string | undefined, string>> {
  const code = String(await nuxt.buildOutputs[key]() ?? 'export default {}')
  const body = code.trim().replace(/;$/, '')
  let rest: string
  if (body.startsWith('export default ')) {
    rest = body.slice('export default '.length)
  } else if (body.startsWith('export const ')) {
    rest = `undefined\n${body}`
  } else {
    throw new Error(`[nuxt] Deferred build output \`${key}\` must be a module body of the form \`export default <expression>\` or \`export const <name> = <expression>\`.`)
  }

  const expressions = new Map<string | undefined, string>()
  let name: string | undefined
  let match: RegExpMatchArray | null
  while ((match = rest.match(NAMED_EXPORT_RE))) {
    expressions.set(name, rest.slice(0, match.index).trim().replace(/;$/, ''))
    name = match[1]
    rest = rest.slice(match.index! + match[0].length)
  }
  expressions.set(name, rest.trim().replace(/;$/, ''))
  return expressions
}

/**
 * Resolves the `nuxt/internal/*` build-output specifiers for the ssr environment.
 *
 * `nuxt/internal/entry` resolves to its value provider's re-export body. Every other key
 * is deferred to `generateBundle` in a production build (see `DEFERRED_KEYS`),
 * so it picks up values finalised after the ssr env has bundled.
 */
function NuxtBuildOutputsPlugin (nuxt: Nuxt & { _nitro?: Nitro }, serverRuntime: NuxtServerRuntime): VitePlugin {
  const { sentinel, literalRE, anyRE } = createSentinels()

  const outputs: Record<string, keyof NuxtBuildOutputs> = {}
  for (const [specifier, module] of Object.entries(serverRuntime.modules)) {
    if (module.output) {
      outputs[specifier] = module.output
    }
  }
  const inlinedSpecifiers = new Set<string>()

  return {
    name: 'nuxt:build-outputs',
    applyToEnvironment: env => env.name === 'ssr',
    resolveId: {
      order: 'pre',
      filter: { id: new RegExp(`^(?:${Object.keys(outputs).map(id => escapeRE(id)).join('|')})$`) },
      handler (id) {
        return VIRTUAL_PREFIX + id
      },
    },
    load: {
      order: 'pre',
      filter: { id: VIRTUAL_PREFIX_RE },
      async handler (id) {
        const specifier = id.slice(VIRTUAL_PREFIX.length)

        const key = outputs[specifier]
        if (!key) { return }

        // In a production build, defer keys whose value is only final after the
        // ssr env has bundled. They emit a sentinel here, substituted in
        // `generateBundle`.
        if (!nuxt.options.dev && DEFERRED_KEYS.has(key)) {
          if (DEFERRED_WHILE_PENDING.has(key)) {
            const code = nuxt.buildOutputs[key]()
            if (typeof code === 'string') {
              inlinedSpecifiers.add(specifier)
              return { code, map: null }
            }
            code.catch(() => {})
          }
          const statements = [`export default ${JSON.stringify(sentinel(specifier))}`]
          for (const name of DEFERRED_NAMED_EXPORTS[key] ?? []) {
            statements.push(`export const ${name} = ${JSON.stringify(sentinel(specifier, name))}`)
          }
          return { code: statements.join('\n'), map: null }
        }

        const code = await nuxt.buildOutputs[key]()
        return { code: code ?? '', map: null }
      },
    },
    generateBundle: {
      // The deferred providers are only final once this env's own
      // `generateBundle` has run: `post` so it follows `SSRStylesPlugin`'s ssr
      // `generateBundle` and the `ClientManifestPlugin` provider's lazy
      // `build:manifest`.
      order: 'post',
      async handler (_options, bundle) {
        if (nuxt.options.dev || this.environment?.name !== 'ssr') { return }

        const replacements = new Map<string, string>()
        for (const [specifier, key] of Object.entries(outputs)) {
          if (!DEFERRED_KEYS.has(key) || inlinedSpecifiers.has(specifier)) { continue }
          const expressions = await getDeferredExpressions(nuxt, key)
          replacements.set(sentinel(specifier), `(${expressions.get(undefined)})`)
          for (const name of DEFERRED_NAMED_EXPORTS[key] ?? []) {
            replacements.set(sentinel(specifier, name), `(${expressions.get(name) ?? 'undefined'})`)
          }
        }

        const sourcemap = !!this.environment.config.build.sourcemap
        for (const file of Object.values(bundle)) {
          if (file.type !== 'chunk') { continue }
          const edits: CodeEdit[] = []
          for (const match of file.code.matchAll(literalRE)) {
            const expression = replacements.get(match[2]!)
            if (!expression) {
              throw new Error(`[nuxt] Unknown build output placeholder \`${match[2]}\` in \`${file.fileName}\`.`)
            }
            edits.push({ start: match.index, end: match.index + match[0].length, content: expression })
          }
          if (edits.length) {
            const map = sourcemap ? file.map : null
            const result = applyEdits(file.code, map?.mappings, edits)
            if (map) {
              map.mappings = result.mappings!
              file.map = map
            }
            file.code = result.code
          }
          if (anyRE.test(file.code)) {
            throw new Error(`[nuxt] Failed to substitute build output placeholder in \`${file.fileName}\`. This is a bug in Nuxt; please report it.`)
          }
        }
      },
    },
  }
}

/**
 * Applies `devServer.cors` to the requests Vite serves: the Vite base, routes mounted on Vite's
 * middleware stack, and `server.proxy` paths. The headers, unless a later middleware changed them,
 * are reverted while the middleware of `nitroPlugins` handles a request, and put back when it passes
 * the request on or when a response of the Nitro environment carries `devAssets404Token` in the
 * `x-nuxt-dev-assets-404` header.
 * Preflights to Nitro routes are left to Nitro.
 */
export function ViteCorsPlugin (nuxt: Nuxt, nitro: Nitro, nitroPlugins: VitePlugin[], devAssets404Token: string): VitePlugin[] {
  const corsHeaders = new WeakMap<ServerResponse, Array<[name: string, value: string, previous: ReturnType<ServerResponse['getHeader']>]>>()
  const removeCorsHeaders = (res: ServerResponse) => {
    const applied = corsHeaders.get(res)
    if (res.headersSent || !applied) { return }
    const headers = applied.filter(([name, value]) => res.getHeader(name) === value)
    corsHeaders.set(res, headers)
    for (const [name, , previous] of headers) {
      if (previous === undefined) {
        res.removeHeader(name)
      } else {
        res.setHeader(name, previous)
      }
    }
  }
  const restoreCorsHeaders = (res: ServerResponse) => {
    if (res.headersSent) { return }
    for (const [name, value, previous] of corsHeaders.get(res) || []) {
      if (res.getHeader(name) === previous) {
        res.setHeader(name, value)
      }
    }
  }

  const corsPlugin: VitePlugin = {
    name: 'nuxt:dev-server-cors',
    configureServer: {
      // ahead of `nitro/vite`'s dev middleware, which passes preflights for module paths to the
      // renderer
      order: 'pre',
      handler (server) {
        const proxyPatterns = Object.keys(server.config.server.proxy || {}).flatMap((key): Array<string | RegExp> => {
          if (!key.startsWith('^')) { return [key] }
          try {
            return [new RegExp(key)]
          } catch {
            return []
          }
        })
        // the middleware stack can change, so it is checked on each request
        const isMountedRoute = (url: string) => server.middlewares.stack.some(mw => mw.route.length > 1 && matchesMiddlewareRoute(mw.route, url))
        const isViteRoute = (url: string) => url.startsWith(server.config.base)
          || proxyPatterns.some(pattern => typeof pattern === 'string' ? url.startsWith(pattern) : pattern.test(url))
        const isPreflightToNitroRoute = createNitroPreflightMatcher(nuxt, nitro)
        const devServerDeps = Promise.all([import('nitro/h3'), import('srvx/node')])

        server.middlewares.use(async (req, res, next) => {
          const url = req.originalUrl ?? req.url
          if (!url) {
            return next()
          }
          let passThrough = false
          let statusCode = 204
          try {
            const [{ H3Event, handleCors }, { NodeRequest }] = await devServerDeps
            if (!isMountedRoute(url) && (!isViteRoute(url) || (req.method === 'OPTIONS' && isPreflightToNitroRoute(req, url, H3Event)))) {
              passThrough = true
            } else {
              const event = new H3Event(new NodeRequest({ req, res }))
              const preflight = handleCors(event, nuxt.options.devServer.cors)
              const headers: Array<[string, string, ReturnType<ServerResponse['getHeader']>]> = []
              for (const [name, value] of event.res.headers) {
                if (name.startsWith('access-control-')) {
                  headers.push([name, value, res.getHeader(name)])
                }
                res.setHeader(name, value)
              }
              if (!preflight) {
                corsHeaders.set(res, headers)
                keepVary(res)
                passThrough = true
              } else {
                statusCode = preflight.status ?? 204
              }
            }
          } catch (error) {
            return next(error)
          }
          if (passThrough) {
            return next()
          }
          res.statusCode = statusCode
          res.end()
        })

        const nitroEnv = server.environments.nitro as (DevEnvironment & { dispatchFetch?: (request: Request) => Promise<Response> }) | undefined
        const dispatchFetch = nitroEnv?.dispatchFetch
        if (!nitroEnv || !dispatchFetch) { return }
        nitroEnv.dispatchFetch = async (request) => {
          const response = await dispatchFetch.call(nitroEnv, request)
          const marker = response.headers.get(DEV_ASSETS_404_HEADER)
          if (marker === null) { return response }
          const res = (request as { runtime?: { node?: { res?: ServerResponse } } }).runtime?.node?.res
          if (res && marker === devAssets404Token) {
            restoreCorsHeaders(res)
          }
          const headers = new Headers(response.headers)
          headers.delete(DEV_ASSETS_404_HEADER)
          return new Response(response.body, { status: response.status, statusText: response.statusText, headers })
        }
      },
    },
  }

  return [
    corsPlugin,
    aroundMiddlewareOf('nuxt:dev-server-cors:nitro-enter', removeCorsHeaders),
    ...nitroPlugins,
    aroundMiddlewareOf('nuxt:dev-server-cors:nitro-leave', restoreCorsHeaders),
  ]
}

function aroundMiddlewareOf (name: string, handle: (res: ServerResponse) => void): VitePlugin {
  const middleware: Connect.NextHandleFunction = (_req, res, next) => {
    handle(res)
    next()
  }
  return {
    name,
    configureServer (server) {
      server.middlewares.use(middleware)
      return () => {
        server.middlewares.use(middleware)
      }
    },
  }
}

function keepVary (res: ServerResponse) {
  const vary = res.getHeader('vary')
  if (!vary) { return }
  const setHeader = res.setHeader.bind(res)
  res.setHeader = (name, value) => {
    if (name.toLowerCase() !== 'vary') {
      return setHeader(name, value)
    }
    const fields = [vary, value].flat().join(',').split(',').map(field => field.trim()).filter(Boolean)
    return setHeader(name, [...new Map(fields.map(field => [field.toLowerCase(), field])).values()].join(', '))
  }
}

function createNitroPreflightMatcher (nuxt: Nuxt, nitro: Nitro) {
  // the `base-url` middleware strips the app base URL and dispatches the request to Nitro again
  const appBaseURL = withoutTrailingSlash(nuxt.options.app.baseURL)
  const runtimeBaseURL = nuxt.options.experimental.runtimeBaseURL && appBaseURL.startsWith('/') && appBaseURL !== '/' ? appBaseURL : undefined
  return (req: IncomingMessage, url: string, H3Event: typeof import('nitro/h3').H3Event): boolean => {
    const requestMethod = req.headers['access-control-request-method']
    const methods = ['OPTIONS', ...typeof requestMethod === 'string' ? [requestMethod.toUpperCase()] : []]
    try {
      const href = new URL(url, 'http://localhost').href
      const pathnames = new Set([new URL(href).pathname, new H3Event(new Request(href)).url.pathname])
      for (const pathname of [...pathnames]) {
        if (runtimeBaseURL && (pathname === runtimeBaseURL || pathname.startsWith(runtimeBaseURL + '/'))) {
          pathnames.add(pathname.slice(runtimeBaseURL.length) || '/')
        }
      }
      return methods.some(method => [...pathnames].some(pathname => nitro.routing.hasRoute(method, pathname)
        // route rules are applied to the response of a route Vite serves, so a policy on one would be lost
        || nitro.routing.routeRules.matchAll(method, withBase(pathname, nitro.options.baseURL)).some(rule => rule.proxy || rule.redirect)))
    } catch {
      return true
    }
  }
}

function matchesMiddlewareRoute (route: string, url: string): boolean {
  const base = route.replace(/\/$/, '').toLowerCase()
  const path = url.replace(/[?#].*$/, '').toLowerCase()
  if (!base || !path.startsWith(base)) {
    return false
  }
  const boundary = path[base.length]
  return !boundary || boundary === '/' || boundary === '.'
}

/**
 * Dev-only: push the CSS the ssr module graph has loaded to the module-runner
 * workers over their env hot channels.
 */
function DevClientCssPlugin (nuxt: Nuxt): VitePlugin {
  let push: (() => void) | undefined
  return {
    name: 'nuxt:dev-client-css',
    configureServer (server) {
      const ssr = server.environments.ssr
      if (!ssr) { return }
      // The CSS always comes from the ssr graph, but the virtual that consumes
      // it is evaluated in whichever runner imports it: the `dev-client-css`
      // middleware runs in the `nitro` environment while the renderer entry
      // runs in `ssr`. Each environment has its own hot channel, so both have
      // to be fed or the middleware never receives a set.
      const targets = [ssr, server.environments.nitro].filter(env => !!env)
      push = () => {
        const css = collectDevCss(nuxt, ssr.moduleGraph)
        for (const env of targets) { env.hot.send(DEV_CLIENT_CSS_EVENT, css) }
      }
      for (const env of targets) { env.hot.on(DEV_CLIENT_CSS_SEED, push) }
    },
    transform: {
      handler (_code, id) {
        if (this.environment.name === 'ssr' && IS_CSS_RE.test(id)) { push?.() }
      },
    },
    // An edit that drops a `<style>` block transforms no CSS, so the pushed set
    // would keep linking a style module that now 500s until something else
    // pushes. Re-transforming the edited modules updates their imports first.
    async hotUpdate ({ modules }) {
      if (this.environment.name !== 'ssr' || !push) { return }
      await Promise.all(modules.map(mod => mod.url && this.environment.transformRequest(mod.url).catch(() => {})))
      push()
    },
  }
}

/**
 * Apply the server-only compile-time constants to the `nitro` environment as
 * `define`, so they are substituted in dev as well as in a build.
 */
function NitroDefinePlugin (nuxt: Nuxt): VitePlugin {
  return {
    name: 'nuxt:nitro-define',
    config: () => ({
      environments: {
        nitro: {
          define: getServerReplacements(nuxt),
        },
      },
    }),
  }
}

const DEFERRED_NITRO_APP_ID = '\0nuxt:deferred-nitro-app'

/**
 * Let the server runtime start in the `ssr` environment without waiting for `nitro/app`, which that
 * environment reads from the `nitro` one once the whole Nitro app is evaluated. The renderer awaits
 * `ready()` before it handles a request, so the other exports are only called once it has loaded.
 */
function DeferredNitroAppPlugin (): VitePlugin {
  const runtimeDir = resolve(distDir, 'runtime')
  return {
    name: 'nuxt:deferred-nitro-app',
    enforce: 'pre',
    applyToEnvironment: env => env.name === 'ssr',
    resolveId: {
      order: 'pre',
      filter: { id: /^nitro\/app$/ },
      handler (_id, importer) {
        if (importer && isWithinDir(normalize(importer), runtimeDir)) {
          return DEFERRED_NITRO_APP_ID
        }
      },
    },
    load: {
      filter: { id: new RegExp(`^${escapeRE(DEFERRED_NITRO_APP_ID)}$`) },
      handler () {
        return [
          `import ${JSON.stringify(resolve(distDir, 'runtime/utils/dev-preload'))}`,
          'let app',
          'export const ready = async () => { app ??= await import(\'nitro/app\') }',
          ...['getRouteRules', 'useNitroApp', 'useNitroHooks'].map(name => `export const ${name} = (...args) => app.${name}(...args)`),
          'ready().catch(() => {})',
        ].join('\n')
      },
    },
  }
}

const NITRO_DEV_NODE_EXTERNALS = [
  'h3',
  'srvx',
  'rou3',
  'crossws',
  'ocache',
  'unstorage',
  '@unhead/vue',
]
const NITRO_DEV_NODE_EXTERNALS_RE = new RegExp(`^(?:${NITRO_DEV_NODE_EXTERNALS.join('|')})(?:/|$)`)

/**
 * Load the dependencies of the server runtime with Node in dev, rather than transforming them.
 *
 * Only imports made by Nitro, by this package or by a virtual module are resolved here. Any other
 * importer may have its own copy of the same package.
 */
export function NitroDevExternalsPlugin (nuxt: Nuxt, nitro: Nitro): VitePlugin {
  const runner = nitro.options.devServer?.runner || process.env.NITRO_DEV_RUNNER || 'node-worker'
  const enabled = (runner === 'node-worker' || runner === 'node-process') && nitro.options.noExternals !== true
  const resolvedCache = new Map<string, string | undefined>()
  const nitroPkg = resolveModulePath('nitro/package.json', { from: [nuxt.options.rootDir, ...nuxt.options.modulesDir, import.meta.url], try: true })
  const nitroDir = nitroPkg && dirname(nitroPkg)
  const isRuntimeImporter = (importer: string | undefined) => {
    if (!importer || !isAbsolute(importer)) { return true }
    const file = normalize(importer)
    return isWithinDir(file, distDir) || (!!nitroDir && isWithinDir(file, nitroDir) && !isWithinDir(file, join(nitroDir, 'node_modules')))
  }

  return {
    name: 'nuxt:nitro-dev-externals',
    enforce: 'pre',
    applyToEnvironment: env => enabled && env.name === 'nitro',
    config () {
      if (!enabled) {
        return
      }
      return {
        environments: {
          nitro: {
            resolve: {
              external: NITRO_DEV_NODE_EXTERNALS,
              noExternal: ['@nuxt/nitro-server', '@nuxt/nitro-compat'],
            },
          },
        },
      }
    },
    resolveId: {
      order: 'pre',
      filter: { id: NITRO_DEV_NODE_EXTERNALS_RE },
      handler (id, importer) {
        if (!enabled || !isRuntimeImporter(importer)) {
          return
        }
        if (!resolvedCache.has(id)) {
          resolvedCache.set(id, resolveModulePath(id, {
            from: [...nitroDir ? [nitroDir] : [], import.meta.url],
            conditions: ['node', 'import', 'default'],
            try: true,
          }))
        }
        return resolvedCache.get(id)
      },
    },
  }
}

/** Written next to the ssr output, so that a build cache hit can tell whether it is still valid. */
const SSR_INPUTS_FILE = 'nuxt-ssr-inputs.json'

interface SsrInputs {
  /** The hash of every file the ssr build wrote, so that a partial or stale restore is not reused. */
  files: Record<string, string>
  /** The hash of the ssr environment options, which depend on Nitro options such as the preset. */
  config: string
  /** The hash of each Nitro virtual module the ssr build bundled, by specifier. */
  virtuals: Record<string, string>
}

function hashFile (content: Buffer): string {
  return createHash('sha256').update(content).digest('base64url')
}

type PathReplacements = Array<[path: string, replacement: string]>

/**
 * `buildDir` moves into `node_modules/.cache/nuxt/.nuxt` once `.nuxt` exists, while `typesDir`
 * stays at `<rootDir>/.nuxt`, and test utilities build in a new directory each time. Neither
 * changes what the build does, so both are replaced with a placeholder, types first.
 */
function getBuildDirReplacements (root: string, buildDir: string, typesDir = buildDir): PathReplacements {
  const forms = (dir: string, suffix = '') => {
    const clean = withoutTrailingSlash(dir)
    const abs = withoutTrailingSlash(resolve(root, clean))
    const rel = withoutTrailingSlash(relative(root, abs))
    return [...new Set([abs, clean, ...(rel ? [rel] : [])])].sort((a, b) => b.length - a.length).map(form => form + suffix)
  }
  return [
    ...forms(typesDir, '/types/').map(form => [form, '<typesDir>/types/'] as [string, string]),
    ...forms(buildDir).map(form => [form, '<buildDir>'] as [string, string]),
  ]
}

function normalizeBuildDirValue (value: unknown, replacements: PathReplacements, seen = new WeakMap<object, unknown>()): unknown {
  if (typeof value === 'string') {
    let out = value
    for (const [path, replacement] of replacements) {
      if (out.includes(path)) {
        out = out.replaceAll(path, replacement)
      }
    }
    return out
  }
  if (!value || typeof value !== 'object') {
    return value
  }
  if (value instanceof RegExp) {
    let source = value.source
    for (const [path, replacement] of replacements) {
      const escaped = escapeRE(path)
      const regexEscaped = escaped.replaceAll('/', '\\/')
      const regexReplacement = replacement.replaceAll('/', '\\/')
      if (source.includes(regexEscaped)) {
        source = source.replaceAll(regexEscaped, regexReplacement)
      } else if (source.includes(escaped)) {
        source = source.replaceAll(escaped, regexReplacement)
      } else if (source.includes(path)) {
        source = source.replaceAll(path, regexReplacement)
      }
    }
    return source === value.source ? value : new RegExp(source, value.flags)
  }
  if (seen.has(value)) {
    return seen.get(value)
  }
  if (Array.isArray(value)) {
    const out: unknown[] = []
    seen.set(value, out)
    for (let i = 0; i < value.length; i++) {
      out[i] = normalizeBuildDirValue(value[i], replacements, seen)
    }
    return out
  }
  const out: Record<string, unknown> = {}
  seen.set(value, out)
  for (const key in value as Record<string, unknown>) {
    out[key] = normalizeBuildDirValue((value as Record<string, unknown>)[key], replacements, seen)
  }
  return out
}

export function hashEnvironmentConfig (config: ResolvedConfig, buildDir?: string, typesDir?: string): string {
  const input = { define: config.define, resolve: config.resolve, build: config.build }
  if (!buildDir) {
    return hash(input)
  }
  return hash(normalizeBuildDirValue(input, getBuildDirReplacements(config.root, buildDir, typesDir)))
}

function hashVirtual (code: string | undefined, replacements: PathReplacements): string {
  return hash(normalizeBuildDirValue(code ?? '', replacements))
}

const NITRO_VIRTUAL_EXCLUDE_RE = /^(?:\.\.?(?:[\\/]|$)|[\0\\/]|[a-z]:[\\/])/i

export function NitroVirtualBridge (nuxt: Nuxt, nitro: Nitro): VitePlugin {
  const virtuals: Record<string, string> = {}
  const replacements = (root: string) => getBuildDirReplacements(root, nitro.options.buildDir, nuxt.options.typesDir)
  let server: ViteDevServer | undefined

  if (nuxt.options.dev) {
    const reloadChanged = async () => {
      const environment = server?.environments.ssr
      if (!environment) { return }
      // Nitro takes seconds to close while it reloads
      if (await getNativeRuntimeApi(server!.config.plugins)?.refresh()) { return }
      for (const specifier in virtuals) {
        const entry = nitro.options.virtual[specifier]
        const code = typeof entry === 'function' ? await entry() : entry
        const module = environment.moduleGraph.getModuleById(NITRO_VIRTUAL_PREFIX + specifier)
        if (module && hashVirtual(code, replacements(environment.config.root)) !== virtuals[specifier]) {
          await environment.reloadModule(module)
        }
      }
    }
    nuxt.hook('app:templatesGenerated', reloadChanged)
    // the renderer config depends on route rules, which can change without any app template
    nitro.hooks.hook('build:reload', reloadChanged)
  }

  const resolveIdHook: {
    order: 'pre'
    filter?: { id: { exclude: RegExp } }
    handler: (id: string) => string | undefined
  } = {
    order: 'pre',
    handler (id) {
      if (nitro.options.virtual[id]) {
        return NITRO_VIRTUAL_PREFIX + id
      }
    },
  }

  const syncResolveIdFilter = () => {
    if (Object.keys(nitro.options.virtual).some(key => NITRO_VIRTUAL_EXCLUDE_RE.test(key))) {
      delete resolveIdHook.filter
    } else {
      resolveIdHook.filter = { id: { exclude: NITRO_VIRTUAL_EXCLUDE_RE } }
    }
  }
  syncResolveIdFilter()

  return {
    name: 'nuxt:nitro-virtual-bridge',
    applyToEnvironment: env => env.name === 'ssr',
    config () {
      syncResolveIdFilter()
    },
    configureServer (devServer) {
      server = devServer
    },
    resolveId: resolveIdHook,
    load: {
      order: 'pre',
      filter: { id: NITRO_VIRTUAL_PREFIX_RE },
      async handler (id) {
        const specifier = id.slice(NITRO_VIRTUAL_PREFIX.length)
        const entry = nitro.options.virtual[specifier]
        const code = typeof entry === 'function' ? await entry() : entry
        virtuals[specifier] = hashVirtual(code, replacements(this.environment.config.root))
        return { code: code ?? '', map: null }
      },
    },
    writeBundle: {
      // after any plugin that edits the written files
      order: 'post',
      async handler (options, bundle) {
        const files: Record<string, string> = {}
        for (const fileName in bundle) {
          files[fileName] = hashFile(await readFile(resolve(options.dir!, fileName)))
        }
        const inputs: SsrInputs = { files, config: hashEnvironmentConfig(this.environment.config, nitro.options.buildDir, nuxt.options.typesDir), virtuals }
        await writeFile(resolve(options.dir!, SSR_INPUTS_FILE), JSON.stringify(inputs))
      },
    },
  }
}

/**
 * Whether the ssr output restored by a build cache hit can be used without building the ssr
 * environment again. The cache key leaves out Nitro options and server code, but the ssr build
 * depends on them through its environment options and the Nitro virtual modules it bundles.
 */
export function canReuseSsrBuild (nitro: Nitro, environment: BuildEnvironment, typesDir?: string): Promise<boolean> {
  return matchesSsrInputs(nitro, environment, typesDir).catch(() => false)
}

async function matchesSsrInputs (nitro: Nitro, environment: BuildEnvironment, typesDir?: string): Promise<boolean> {
  // TODO: nitro only records a service entry while building it, so a skipped ssr build is imported
  // as the `vite/services/ssr` directory, which resolves to its `index.mjs`
  if (!existsSync(resolve(nitro.options.buildDir, 'vite/services/ssr/index.mjs'))) {
    return false
  }
  const outDir = resolve(environment.config.root, environment.config.build.outDir)
  const inputs = JSON.parse(await readFile(resolve(outDir, SSR_INPUTS_FILE), 'utf8')) as SsrInputs
  if (inputs.config !== hashEnvironmentConfig(environment.config, nitro.options.buildDir, typesDir)) {
    return false
  }
  for (const [fileName, expected] of Object.entries(inputs.files)) {
    if (hashFile(await readFile(resolve(outDir, fileName))) !== expected) {
      return false
    }
  }
  const replacements = getBuildDirReplacements(environment.config.root, nitro.options.buildDir, typesDir)
  for (const [specifier, expected] of Object.entries(inputs.virtuals)) {
    const entry = nitro.options.virtual[specifier]
    const code = typeof entry === 'function' ? await entry() : entry
    if (hashVirtual(code, replacements) !== expected) {
      return false
    }
  }
  return true
}

async function hashDirectoryFiles (dir: string, rootDir: string, isIgnored: (path: string) => boolean): Promise<Array<[string, string]>> {
  if (!existsSync(dir)) {
    return []
  }
  const results: Array<[string, string]> = []
  async function walkDir (current: string): Promise<void> {
    const entries = await readdir(current, { withFileTypes: true }).catch(() => [])
    await Promise.all(entries.map(async (entry) => {
      const fullPath = join(current, entry.name)
      if (entry.name === 'node_modules' || isIgnored(fullPath)) {
        return
      }
      if (entry.isDirectory()) {
        await walkDir(fullPath)
      } else if (entry.isFile()) {
        const content = await readFile(fullPath).catch(() => undefined)
        if (content) {
          results.push([relative(rootDir, fullPath), hashFile(content)])
        }
      }
    }))
  }
  await walkDir(dir)
  results.sort(([a], [b]) => a.localeCompare(b))
  return results
}

function hasPrerenderConfig (nitro: Nitro): boolean {
  if (nitro.options.static) {
    return true
  }
  if (nitro.options.prerender?.routes?.length || nitro.options.prerender?.crawlLinks) {
    return true
  }
  for (const rule of Object.values(nitro.options.routeRules || {})) {
    if (rule && typeof rule === 'object' && 'prerender' in rule && rule.prerender) {
      return true
    }
  }
  return false
}

/**
 * Computes a cache key covering the Nitro server build inputs so an unchanged Nitro build can be
 * restored from cache when the SSR environment was also reused. Returns `undefined` when static or
 * prerendered output must run.
 */
export async function getNitroBuildCacheKey (nuxt: Nuxt, nitro: Nitro, environment: BuildEnvironment): Promise<string | undefined> {
  if (environment.name !== 'nitro' || hasPrerenderConfig(nitro) || !nitro.options.output.serverDir) {
    return undefined
  }
  const ssrInputsPath = resolve(nitro.options.buildDir, 'vite/services/ssr', SSR_INPUTS_FILE)
  if (!existsSync(ssrInputsPath)) {
    return undefined
  }
  const ssrInputsRaw = await readFile(ssrInputsPath, 'utf8').catch(() => undefined)
  if (!ssrInputsRaw) {
    return undefined
  }

  const isIgnored = createIsIgnored(nuxt)
  const serverFiles: Array<[string, string]> = []
  for (const layer of nuxt.options._layers) {
    if (isInsideNodeModules(layer.cwd)) { continue }
    const serverDir = resolve(layer.cwd, layer.config.serverDir || 'server')
    serverFiles.push(...await hashDirectoryFiles(serverDir, nuxt.options.rootDir, isIgnored))
  }
  serverFiles.sort(([a], [b]) => a.localeCompare(b))

  const replacements = getBuildDirReplacements(environment.config.root, nitro.options.buildDir, nuxt.options.typesDir)

  const virtualHashes: Array<[string, string]> = []
  for (const specifier of Object.keys(nitro.options.virtual).sort()) {
    const entry = nitro.options.virtual[specifier]
    try {
      const code = typeof entry === 'function' ? await entry() : entry
      virtualHashes.push([specifier, hash(normalizeBuildDirValue(code ?? '', replacements))])
    } catch {
      return undefined
    }
  }

  const stripBundlerPlugins = (opts: unknown) => {
    if (!opts || typeof opts !== 'object') {
      return opts
    }
    const { plugins: _plugins, ...rest } = opts as Record<string, unknown>
    return rest
  }
  const rawBuild = environment.config.build as unknown as Record<string, unknown>
  const nitroBuildOptions = {
    ...rawBuild,
    rolldownOptions: stripBundlerPlugins(rawBuild.rolldownOptions),
    rollupOptions: stripBundlerPlugins(rawBuild.rollupOptions),
  }

  // The server bundle inlines the size, type and etag of every public asset. The client build's own
  // assets are left out: the build cache key of the Vue build, which this key is combined with,
  // already determines them.
  const publicDir = nitro.options.output.publicDir
  let publicFiles: Array<[string, string]> = []
  if (publicDir && !nitro.options.noPublicDir) {
    const clientAssetsDir = withoutTrailingSlash(join(publicDir, nuxt.options.app.buildAssetsDir))
    const manifestDir = join(clientAssetsDir, 'builds')
    const isClientAsset = (path: string) => clientAssetsDir !== publicDir && path.startsWith(clientAssetsDir + '/') && path !== manifestDir && !path.startsWith(manifestDir + '/')
    publicFiles = await hashDirectoryFiles(publicDir, publicDir, isClientAsset)
  }

  const serverAssetFiles: Array<[string, Array<[string, string]>]> = []
  for (const asset of nitro.options.serverAssets ?? []) {
    if (!asset?.dir) { continue }
    const assetDir = resolve(nitro.options.rootDir || nuxt.options.rootDir, asset.dir)
    serverAssetFiles.push([asset.baseName, await hashDirectoryFiles(assetDir, assetDir, () => false)])
  }

  return hash({
    format: 2,
    publicFiles,
    serverAssetFiles,
    serveStatic: nitro.options.serveStatic,
    baseURL: nitro.options.baseURL,
    publicAssets: normalizeBuildDirValue(nitro.options.publicAssets, replacements),
    serverAssets: normalizeBuildDirValue(nitro.options.serverAssets, replacements),
    nuxtVersion: nuxt._version,
    buildId: nuxt.options.buildId,
    ssrInputs: hash(ssrInputsRaw),
    envConfig: normalizeBuildDirValue({
      define: environment.config.define,
      resolve: environment.config.resolve,
      build: nitroBuildOptions,
    }, replacements),
    serverFiles,
    virtualHashes,
    nitro: normalizeBuildDirValue({
      preset: nitro.options.preset,
      compatibilityDate: nitro.options.compatibilityDate,
      routeRules: nitro.options.routeRules,
      runtimeConfig: nitro.options.runtimeConfig,
      storage: (nitro.options as { storage?: unknown }).storage,
      kv: (nitro.options as { kv?: unknown }).kv,
      handlers: nitro.options.handlers,
      plugins: nitro.options.plugins,
      noExternals: nitro.options.noExternals,
      traceDeps: nitro.options.traceDeps,
      minify: nitro.options.minify,
      sourcemap: nitro.options.sourcemap,
      replace: nitro.options.replace,
      node: nitro.options.node,
      outputServerDir: relative(nitro.options.output.dir, nitro.options.output.serverDir),
    }, replacements),
  })
}
