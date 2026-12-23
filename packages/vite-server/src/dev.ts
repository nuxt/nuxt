import type { IncomingMessage, ServerResponse } from 'node:http'
import { inspect } from 'node:util'
import { IS_CSS_RE, bundlerDiagnostics, collectDevCss } from '@nuxt/kit/internal'
import type { Nuxt } from '@nuxt/schema'
import { NodeRequest, sendNodeResponse } from 'srvx/node'
import { staticMiddleware as createStaticMiddleware } from 'srvx/static'
import { joinURL } from 'ufo'
import type { Connect, DevEnvironment, Plugin, ViteDevServer } from 'vite'

import { errorChannelAccess, listenForRemoteDevErrors, reportFileAccess, serveErrorChannel, withDevBadge } from './dev-errors.ts'
import { DEV_CLIENT_CSS_EVENT, DEV_CLIENT_CSS_SEED } from './runtime/dev-css.ts'
import type { DevClientCssGetter } from './runtime/dev-css.ts'
import type { DevErrorContext } from './runtime/dev-error.ts'
import { withoutBaseURL } from './runtime/base.ts'
import { createRequestEvent } from './runtime/event.ts'
import { callServerHandler } from './runtime/handlers.ts'
import { resolveDocument } from './document.ts'
import { createDevServerHandlerMatcher, servedDevServerHandlers } from './handlers.ts'
import { publicDirs } from './output.ts'
import { applyDevSpaCsp, getCompiledSpaCsp } from './spa-csp.ts'

/**
 * The ESM dependencies of the render, which a deploy target's environment loads as they
 * are rather than discovering and pre-bundling them as it reaches them. `nuxt` is one, since
 * its internals import modules that Nuxt's build provides.
 */
const SERVER_RUNTIME_DEPS = [
  'nuxt',
  'vue',
  'vue-router',
  '@vue/shared',
  '@unhead/vue',
  'unhead',
  'vue-bundle-renderer',
  'cookie-es',
  'defu',
  'destr',
  'devalue',
  'errx',
  'hookable',
  'iron-webcrypto',
  'klona',
  'my-bad',
  'nostics',
  'ofetch',
  'pathe',
  'ufo',
  'unctx',
]

export function setupDevServer (nuxt: Nuxt, document: string, serverEntry?: string): void {
  let viteServer: ViteDevServer | undefined
  nuxt.hook('vite:serverCreated', (server) => {
    viteServer = server
  })

  const staticMiddleware = publicDirs(nuxt).map(dir => createStaticMiddleware({ dir }))

  const errorChannel = joinURL(nuxt.options.app.baseURL, nuxt.options.devServer.errorChannel)

  // the same document the client build takes as its HTML input, minus the build
  const shell = async (url: string, request: Request) => {
    const html = await resolveDocument(nuxt, document)
    const transformed = viteServer ? await viteServer.transformIndexHtml(url, html) : html
    const headers = new Headers({ 'content-type': 'text/html;charset=utf-8' })
    if (nuxt.options.csp && nuxt.options.csp.enabled) {
      const policy = getCompiledSpaCsp(nuxt).policy
      if (policy && !policy.nonce) {
        const withBadge = await withDevBadge(nuxt, transformed, errorChannel, request)
        return new Response(applyDevSpaCsp(withBadge, nuxt, headers).html, { headers })
      }
      const cspResult = applyDevSpaCsp(transformed, nuxt, headers)
      return new Response(await withDevBadge(nuxt, cspResult.html, errorChannel, request, cspResult.nonce), { headers })
    }
    return new Response(await withDevBadge(nuxt, transformed, errorChannel, request, viteServer?.config.html?.cspNonce), {
      headers,
    })
  }

  // loaded from the dev module graph, so an edit is picked up by the next render
  const render = async (request: Request) => {
    const module = await viteServer!.ssrLoadModule(serverEntry!) as {
      fetch: (request: Request) => Promise<Response>
      setDevErrorContext?: (context: DevErrorContext) => void
      setDevClientCss?: (getter: DevClientCssGetter) => void
    }
    // set per render, since the module holding it is re-evaluated with the graph
    module.setDevErrorContext?.({
      server: viteServer!,
      cwd: nuxt.options.rootDir,
      channel: errorChannel,
      canRead: reportFileAccess(viteServer!),
      access: errorChannelAccess(nuxt, viteServer!),
    })
    module.setDevClientCss?.(() => collectDevCss(nuxt, viteServer!.environments.ssr.moduleGraph))
    return module.fetch(request)
  }

  let reportedFallthrough = false
  const respond = (request: Request, url: string) => {
    if (!serverEntry || !viteServer) {
      return shell(url, request)
    }
    if (!('runner' in viteServer.environments.ssr)) {
      if (!reportedFallthrough) {
        reportedFallthrough = true
        bundlerDiagnostics.NUXT_B7037()
      }
      return new Response('Internal Server Error', { status: 500 })
    }
    return render(request)
  }

  const serveStatic = (request: Request): Promise<Response | undefined> => {
    const url = withoutBaseURL(new URL(request.url), nuxt.options.app.baseURL)
    if (!url) {
      return Promise.resolve(undefined)
    }
    const staticRequest = url.href === request.url ? request : new Request(url, { method: request.method, headers: request.headers, signal: request.signal })
    const next = (index: number): Promise<Response | undefined> => {
      const middleware = staticMiddleware[index]
      return Promise.resolve(middleware?.(staticRequest, () => next(index + 1) as Promise<Response>))
    }
    return next(0)
  }

  // with SSR, a deploy target renders documents through `#server-entry`
  const isDocumentRequest = (req: IncomingMessage) => !serverEntry
    && (req.method === 'GET' || req.method === 'HEAD')
    && (req.headers['sec-fetch-mode'] === 'navigate' || !!req.headers.accept?.includes('text/html'))

  nuxt.options.vite.plugins.push({
    name: 'nuxt:vite-server:dev',
    enforce: 'pre',
    apply: 'serve',
    configEnvironment (name, config) {
      if (serverEntry && name !== 'client' && (config.consumer ?? 'server') === 'server') {
        return { optimizeDeps: { exclude: [...SERVER_RUNTIME_DEPS] } }
      }
    },
    configureServer: {
      order: 'pre',
      handler (server) {
        if (serverEntry) {
          listenForRemoteDevErrors(nuxt, server, errorChannel)
        }
        // with no server entry, nothing else serves the channel
        const serveChannel = serverEntry ? undefined : serveErrorChannel(nuxt, server, errorChannel)
        const findDevHandler = createDevServerHandlerMatcher(servedDevServerHandlers(nuxt))
        const serveDevHandler = (request: Request) => {
          if (!findDevHandler) { return }
          const event = createRequestEvent(request)
          return callServerHandler(findDevHandler, event, event.url.pathname, {})
        }
        // ahead of other plugins' post middlewares, which may respond to every request
        return () => {
          server.middlewares.use(async function nuxtDevMiddleware (req: Connect.IncomingMessage, res, next) {
            const viteUrl = req.url
            const url = req.url = req.originalUrl || req.url || '/'
            try {
              if (serveChannel && await serveChannel(req, res)) {
                return
              }
              const request = new NodeRequest({ req, res })
              const response = await serveDevHandler(request)
                ?? await serveStatic(request)
                ?? (isDocumentRequest(req) ? await shell(url, request) : undefined)
              if (response) {
                return await sendNodeResponse(res, response)
              }
              req.url = viteUrl
              next()
            } catch (error) {
              next(error)
            }
          })
        }
      },
    },
  })

  if (serverEntry) {
    nuxt.options.vite.plugins.push(DevClientCssPlugin(nuxt))
  }

  nuxt.server = {
    handler: async (req: IncomingMessage, res: ServerResponse) => {
      try {
        if (viteServer && await handledByVite(viteServer, req, res)) {
          return
        }
        await sendNodeResponse(res, await respond(new NodeRequest({ req, res }), req.url || '/'))
      } catch (error) {
        if (!viteServer?.config.logger.hasErrorLogged(error as Error)) {
          bundlerDiagnostics.NUXT_B7036({ method: req.method!, url: req.url!, error: inspect(error), headersSent: res.headersSent, cause: error }, { method: 'error' })
        }
        if (res.headersSent) {
          res.destroy()
        } else {
          res.statusCode = 500
          res.end('Internal Server Error')
        }
      }
    },
  }
}

function DevClientCssPlugin (nuxt: Nuxt): Plugin {
  const push = (environment: DevEnvironment) => {
    environment.hot.send(DEV_CLIENT_CSS_EVENT, collectDevCss(nuxt, environment.moduleGraph))
  }

  return {
    name: 'nuxt:vite-server:dev-client-css',
    apply: 'serve',
    configureServer (server) {
      for (const environment of Object.values(server.environments)) {
        if (environment.config.consumer !== 'server') { continue }
        environment.hot.on(DEV_CLIENT_CSS_SEED, () => push(environment))
      }
    },
    transform: {
      handler (_code, id) {
        if (this.environment.mode === 'dev' && this.environment.config.consumer === 'server' && IS_CSS_RE.test(id)) {
          push(this.environment)
        }
      },
    },
    // Re-transform edited modules so added or removed `<style>` blocks update the graph's importers before pushing.
    async hotUpdate ({ modules }) {
      if (this.environment.config.consumer !== 'server' || !modules.length) { return }
      await Promise.all(modules.map(mod => mod.url && this.environment.transformRequest(mod.url).catch(() => {})))
      push(this.environment)
    },
  }
}

function handledByVite (server: ViteDevServer, req: IncomingMessage, res: ServerResponse): Promise<boolean> {
  return new Promise<boolean>((resolvePromise, reject) => {
    const originalUrl = req.url
    server.middlewares.handle(req, res, (error?: unknown) => {
      req.url = originalUrl
      if (error) { return reject(error) }
      resolvePromise(false)
    })
    // vite ends the response itself for anything it handles, and then never calls
    // the fallthrough above
    res.on('close', () => resolvePromise(true))
  }).then(handled => handled || res.writableEnded)
}
