import { createHash, randomBytes } from 'node:crypto'
import { existsSync } from 'node:fs'
import { readFile, writeFile } from 'node:fs/promises'
import type { IncomingMessage, ServerResponse } from 'node:http'
import { resolve } from 'pathe'
import { addVitePlugin } from '@nuxt/kit'
import { joinURL, withBase, withoutBase, withoutTrailingSlash } from 'ufo'
import type { BuildEnvironment, Connect, DevEnvironment, ResolvedConfig, ViteDevServer, Plugin as VitePlugin } from 'vite'
import { NodeRequest, toFetchHandler } from 'srvx/node'
import { resolveModulePath } from 'exsolve'
import { hash } from 'ohash'
import { nitro as nitroPlugin } from 'nitro/vite'
import { H3Event, handleCors } from 'nitro/h3'
import escapeRE from 'escape-string-regexp'
import { addRoute as addRou3Route, createRouter as createRou3Router, findRoute } from 'rou3'
import type { RouterContext } from 'rou3'

import type { Nitro } from 'nitro/types'
import type { Nuxt, NuxtBuildOutputs } from '@nuxt/schema'

import { IS_CSS_RE, applyForNuxtCommand, collectDevCss, resolveGlobalCss } from '@nuxt/kit/internal'
import type { NuxtServerRuntime } from '@nuxt/kit/internal'

import { distDir, getServerReplacements, linkStaticDist } from './utils.ts'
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
    nuxt.options.vite.plugins.push(DevRequestUrlPlugin())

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
    vite: {
      services: {
        ssr: {
          entry: resolveModulePath(resolve(distDir, 'runtime/handlers/renderer'), {
            extensions: ['.ts', '.mjs', '.js'],
          }),
        },
      },
    },
  }).map(plugin => applyForNuxtCommand(nuxt, plugin))
  nuxt.options.vite.plugins.push(devServerCors ? ViteCorsPlugin(nuxt, nitro, nitroPlugins, devAssets404Token) : nitroPlugins)

  if (nuxt.options.dev) {
    nuxt.hook('vite:serverCreated', (viteServer, { isServer }) => {
      if (!isServer) { return }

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
  ssrStyles: ['inlinedCSS'],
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
 * Restores the `req.url` Vite's base middleware rewrote before `nitro/vite`'s dev middleware
 * runs, so it must be registered ahead of that plugin.
 * TODO: remove once nitro's dev middleware sees the original URL for dev handler middleware
 */
function DevRequestUrlPlugin (): VitePlugin {
  const originalUrls = new WeakMap<IncomingMessage, string>()
  return {
    name: 'nuxt:nitro-dev-request-url',
    configureServer (server) {
      server.middlewares.use((req, _res, next) => {
        if (req.url) {
          originalUrls.set(req, req.url)
        }
        next()
      })
      return () => {
        server.middlewares.use((req, _res, next) => {
          const url = originalUrls.get(req)
          if (url !== undefined && url !== req.url) {
            req.url = url
          }
          next()
        })
      }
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
        const isPreflightToNitroRoute = createNitroPreflightMatcher(nuxt, nitro, server.config.base)

        server.middlewares.use((req, res, next) => {
          const url = req.originalUrl ?? req.url
          if (!url || (!isMountedRoute(url) && (!isViteRoute(url) || (req.method === 'OPTIONS' && isPreflightToNitroRoute(req, url))))) {
            return next()
          }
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
            return next()
          }
          res.statusCode = preflight.status ?? 204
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

const CATCH_ALL_ROUTE_RE = /^\/(?:\*\*(?::|$)|:\w+\(\.\*\)$)/

function createNitroPreflightMatcher (nuxt: Nuxt, nitro: Nitro, viteBase: string) {
  // the `base-url` middleware strips the app base URL and dispatches the request to Nitro again
  const appBaseURL = withoutTrailingSlash(nuxt.options.app.baseURL)
  const runtimeBaseURL = nuxt.options.experimental.runtimeBaseURL && appBaseURL.startsWith('/') && appBaseURL !== '/' ? appBaseURL : undefined
  let devAppRoutes: RouterContext | undefined
  return (req: IncomingMessage, url: string): boolean => {
    if (withoutBase(url, viteBase).startsWith('/@')) { return false }
    const requestMethod = req.headers['access-control-request-method']
    const methods = ['OPTIONS', ...typeof requestMethod === 'string' ? [requestMethod.toUpperCase()] : []]
    try {
      const href = new URL(withBase(url, nitro.options.baseURL), 'http://localhost').href
      const pathnames = new Set([new URL(href).pathname, new H3Event(new Request(href)).url.pathname])
      for (const pathname of [...pathnames]) {
        if (runtimeBaseURL && (pathname === runtimeBaseURL || pathname.startsWith(runtimeBaseURL + '/'))) {
          pathnames.add(pathname.slice(runtimeBaseURL.length) || '/')
        }
      }
      devAppRoutes ||= createNitroDevAppRoutes(nitro)
      return methods.some(method => [...pathnames].some(pathname => matchesNitroRoute(nitro, devAppRoutes!, method, pathname)))
    } catch {
      return true
    }
  }
}

/** The routes `NitroDevApp` registers for its own handlers, which `nitro/vite` does not expose. */
function createNitroDevAppRoutes (nitro: Nitro): RouterContext {
  const router = createRou3Router()
  const addRoute = (method: string, route: string) => {
    const path = withoutBase(route, nitro.options.baseURL)
    if (path !== '/**' && !path.startsWith('/**:')) {
      addRou3Route(router, method.toUpperCase(), route)
    }
  }
  for (const handler of nitro.options.devHandlers) {
    if (!handler.middleware && handler.route) {
      addRoute(handler.method || '', handler.route)
    }
  }
  for (const asset of nitro.options.publicAssets) {
    if (!asset.fallthrough && asset.baseURL && asset.baseURL !== '/') {
      addRoute('', joinURL(nitro.options.baseURL, asset.baseURL, ':path+'))
    }
  }
  for (const route of Object.keys(nitro.options.devProxy)) {
    addRoute('', route)
  }
  return router
}

function matchesNitroRoute (nitro: Nitro, devAppRoutes: RouterContext, method: string, pathname: string): boolean {
  let match = nitro.routing.routes.match(method, pathname)
  if (method === 'HEAD' && !(match && !Array.isArray(match) && match.method)) {
    match = nitro.routing.routes.match('GET', pathname)
  }
  return [match ?? []].flat().some(handler => handler.route && !CATCH_ALL_ROUTE_RE.test(handler.route))
    || !!findRoute(devAppRoutes, method, pathname)
    || (method === 'HEAD' && !!findRoute(devAppRoutes, 'GET', pathname))
    || nitro.routing.routeRules.matchAll(method, pathname).some(rule => rule.proxy || rule.redirect)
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

function hashEnvironmentConfig (config: ResolvedConfig): string {
  return hash({ define: config.define, resolve: config.resolve, build: config.build })
}

function NitroVirtualBridge (nuxt: Nuxt, nitro: Nitro): VitePlugin {
  const virtuals: Record<string, string> = {}
  let server: ViteDevServer | undefined

  if (nuxt.options.dev) {
    nuxt.hook('app:templatesGenerated', async () => {
      const environment = server?.environments.ssr
      if (!environment) { return }
      for (const specifier in virtuals) {
        const entry = nitro.options.virtual[specifier]
        const code = typeof entry === 'function' ? await entry() : entry
        const module = environment.moduleGraph.getModuleById(NITRO_VIRTUAL_PREFIX + specifier)
        if (module && hash(code ?? '') !== virtuals[specifier]) {
          await environment.reloadModule(module)
        }
      }
    })
  }

  return {
    name: 'nuxt:nitro-virtual-bridge',
    applyToEnvironment: env => env.name === 'ssr',
    configureServer (devServer) {
      server = devServer
    },
    resolveId: {
      order: 'pre',
      handler (id) {
        if (nitro.options.virtual[id]) {
          return NITRO_VIRTUAL_PREFIX + id
        }
      },
    },
    load: {
      order: 'pre',
      filter: { id: NITRO_VIRTUAL_PREFIX_RE },
      async handler (id) {
        const specifier = id.slice(NITRO_VIRTUAL_PREFIX.length)
        const entry = nitro.options.virtual[specifier]
        const code = typeof entry === 'function' ? await entry() : entry
        virtuals[specifier] = hash(code ?? '')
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
        const inputs: SsrInputs = { files, config: hashEnvironmentConfig(this.environment.config), virtuals }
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
export function canReuseSsrBuild (nitro: Nitro, environment: BuildEnvironment): Promise<boolean> {
  return matchesSsrInputs(nitro, environment).catch(() => false)
}

async function matchesSsrInputs (nitro: Nitro, environment: BuildEnvironment): Promise<boolean> {
  // TODO: nitro only records a service entry while building it, so a skipped ssr build is imported
  // as the `vite/services/ssr` directory, which resolves to its `index.mjs`
  if (!existsSync(resolve(nitro.options.buildDir, 'vite/services/ssr/index.mjs'))) {
    return false
  }
  const outDir = resolve(environment.config.root, environment.config.build.outDir)
  const inputs = JSON.parse(await readFile(resolve(outDir, SSR_INPUTS_FILE), 'utf8')) as SsrInputs
  if (inputs.config !== hashEnvironmentConfig(environment.config)) {
    return false
  }
  for (const [fileName, expected] of Object.entries(inputs.files)) {
    if (hashFile(await readFile(resolve(outDir, fileName))) !== expected) {
      return false
    }
  }
  for (const [specifier, expected] of Object.entries(inputs.virtuals)) {
    const entry = nitro.options.virtual[specifier]
    const code = typeof entry === 'function' ? await entry() : entry
    if (hash(code ?? '') !== expected) {
      return false
    }
  }
  return true
}
