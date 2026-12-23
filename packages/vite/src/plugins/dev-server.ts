import type { Connect, Plugin, ServerOptions } from 'vite'
import type { Nuxt, ViteConfig } from '@nuxt/schema'
import { getPort } from 'get-port-please'
import { defu } from 'defu'
import { joinURL } from 'ufo'
import type { IncomingMessage, ServerResponse } from 'node:http'

/**
 * Exposes Nuxt's dev server listener as `server.httpServer` (`null` in middleware mode),
 * so plugins can attach to it, for example to handle WebSocket upgrades.
 */
export function DevListenerPlugin (nuxt: Nuxt): Plugin {
  return {
    name: 'nuxt:dev-listener',
    configureServer: {
      order: 'pre',
      handler (server) {
        server.httpServer ||= nuxt._devServerListener ?? null
      },
    },
  }
}

export function DevServerPlugin (nuxt: Nuxt): Plugin {
  return {
    name: 'nuxt:dev-server',
    async config (config) {
      // Prioritize `optimizeDeps.exclude`. If same dep is in `include` and `exclude`, remove it from `include`
      for (const item of [config.optimizeDeps, config.environments?.client?.optimizeDeps, config.environments?.ssr?.optimizeDeps]) {
        if (!item) {
          continue
        }
        const exclude = new Set(item.exclude ?? [])
        item.include = item.include?.filter(dep => !exclude.has(dep))
      }

      // In build mode we explicitly override any vite options that vite is relying on
      // to detect whether to inject production or development code (such as HMR code)
      if (!nuxt.options.dev && config.server) {
        config.server.hmr = false
      }

      // Vite only handles CORS when the project configures it
      if (config.server?.cors === undefined) {
        config.server ??= {}
        config.server.cors = false
      }

      if (config.server && config.server.hmr !== false) {
        // Attach HMR to Nuxt's dev server (captured in core from the `listen`
        // hook) so it shares the app's port and certificate. Falls back to a
        // dedicated HMR port when that server isn't available (e.g. an older
        // core, where the dev CLI wires this up instead).
        const hmrServer = nuxt._devServerListener
        const serverDefaults: Omit<ServerOptions, 'hmr' | 'ws'> & { hmr: Exclude<ServerOptions['hmr'], boolean>, ws: NonNullable<Exclude<ServerOptions['ws'], false>> } = {
          hmr: {
            protocol: nuxt.options.devServer.https ? 'wss' : undefined,
            server: hmrServer,
            // compile errors are shown by Nuxt's own overlay
            overlay: false,
          },
          ws: {
            server: hmrServer,
          },
        }
        if (!hmrServer && (typeof config.server.ws !== 'object' || !config.server.ws.server)) {
          const hmrPortDefault = 24678 // Vite's default HMR port
          serverDefaults.ws.port = await getPort({
            verbose: false,
            portRange: [hmrPortDefault, hmrPortDefault + 20],
          })
        }
        if (nuxt.options.devServer.https) {
          serverDefaults.https = nuxt.options.devServer.https === true ? {} : nuxt.options.devServer.https
        }
        config.server = defu(config.server, serverDefaults as ViteConfig['server'])
      }
    },
    async configureServer (viteServer) {
      let proxyPatterns: Array<string | RegExp> | undefined
      const isProxyPath = (path: string) => {
        proxyPatterns ||= Object.keys(viteServer.config.server.proxy || {}).flatMap((key): Array<string | RegExp> => {
          if (!key.startsWith('^')) { return [key] }
          try {
            return [new RegExp(key)]
          } catch {
            return []
          }
        })
        return proxyPatterns.some(pattern => typeof pattern === 'string' ? path.startsWith(pattern) : pattern.test(path))
      }

      // the middleware stack can change, so it is checked on each request
      const isViteRoute = (url: string) => url.startsWith(viteServer.config.base!)
        || viteServer.middlewares.stack.some(viteRoute => viteRoute.route.length > 1 && url.startsWith(viteRoute.route))
        || isProxyPath(url)

      // Use a post-hook so this runs after Vite registers its internal middleware.
      // This ensures the URL rewrite to /__skip_vite runs after the proxy middleware.
      const skipTransform = () => {
        const mw: Connect.ServerStackItem = {
          route: '',
          handle: (req: SkippableRequest, res: ServerResponse, next: (err?: any) => void) => {
            // 'Skip' the transform middleware
            if (req._skip_transform && req.url) {
              req.url = joinURL('/__skip_vite', req.url.replace(/\?.*/, ''))
            }
            next()
          },
        }
        const transformHandler = viteServer.middlewares.stack.findIndex(m => m.handle instanceof Function && m.handle.name === 'viteTransformMiddleware')
        if (transformHandler === -1) {
          viteServer.middlewares.stack.push(mw)
        } else {
          viteServer.middlewares.stack.splice(transformHandler, 0, mw)
        }
      }

      // registered ahead of `vite:serverCreated`, whose middleware rewrites the URL of Vite's root assets
      viteServer.middlewares.use((req: SkippableRequest, _res, next) => {
        if (req.url && !isViteRoute(req.url)) {
          req._skip_transform = true
        }
        next()
      })

      // TODO: remove `env` in Nuxt 6
      // eslint-disable-next-line @typescript-eslint/no-deprecated
      await nuxt.callHook('vite:serverCreated', viteServer, { isClient: true, isServer: true })

      return skipTransform
    },
  }
}

type SkippableRequest = IncomingMessage & { _skip_transform?: boolean }
