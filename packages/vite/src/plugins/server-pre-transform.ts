import { IS_CSS_RE } from '@nuxt/kit/internal'
import type { Nuxt } from '@nuxt/schema'
import type { Plugin } from 'vite'

/**
 * Transform the static imports of a server module before they are requested, as a module runner
 * requests them one at a time.
 */
// TODO: remove once we require Vite 8.5, which does this by default, with https://github.com/vitejs/vite/pull/24615
export function ServerPreTransformPlugin (nuxt: Nuxt): Plugin | undefined {
  if (!nuxt.options.dev) { return }

  return {
    name: 'nuxt:server-pre-transform',
    config: config => ({
      environments: { ssr: { dev: { preTransformRequests: config.environments?.ssr?.dev?.preTransformRequests ?? true } } },
    }),
    configureServer (server) {
      const { ssr } = server.environments
      if (!ssr) { return }
      ssr.warmupRequest = async (url) => {
        // dev styles are collected as they are transformed, which needs their importer in the module graph
        if (IS_CSS_RE.test(url)) { return }
        const module = await ssr.moduleGraph.getModuleByUrl(url)
        // a module runner keeps its evaluation of a module that is transformed again before it requests it
        if (module && (module.lastInvalidationTimestamp || module.lastHMRTimestamp)) { return }
        // an error is reported when the module is requested
        await ssr.transformRequest(url).catch(() => {})
      }
    },
  }
}
