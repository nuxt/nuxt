import type { Plugin, ResolvedConfig } from 'vite'
import { ensureDependencyInstalled, getAddDependencyCommand } from '@nuxt/kit'
import { bundlerDiagnostics } from '@nuxt/kit/internal'
import type { Nuxt } from '@nuxt/schema'
import type { Options } from '@vitejs/plugin-vue-jsx'

type HookName = 'transform' | 'resolveId' | 'load'

function handlerOf<K extends HookName> (plugin: Plugin | undefined, name: K) {
  const hook = plugin?.[name]
  return (typeof hook === 'function' ? hook : hook?.handler) as Extract<Plugin[K], (...args: any[]) => any> | undefined
}

const JSX_RE = /\.[jt]sx$/
const VUE_JSX_VIRTUAL_RE = /^\/__vue-jsx/
const DECORATOR_PARSER_PLUGINS = new Set(['decorators', 'decorators-legacy'])

// Parses 2023-11 decorators so `DecoratorsPlugin` can lower them after this Babel pass.
function decoratorsSyntaxPlugin () {
  return {
    name: 'nuxt:syntax-decorators',
    manipulateOptions (_options: unknown, parserOpts: { plugins: Array<string | [string, unknown]> }) {
      if (!parserOpts.plugins.some(plugin => DECORATOR_PARSER_PLUGINS.has(Array.isArray(plugin) ? plugin[0] : plugin))) {
        parserOpts.plugins.push(['decorators', { allowCallParenthesized: false }], 'decoratorAutoAccessors')
      }
    },
  }
}

/**
 * A lazy wrapper around `@vitejs/plugin-vue-jsx` that defers installation
 * and loading of the real plugin until a JSX/TSX file is actually encountered.
 *
 * This avoids pulling in the plugin's heavy dependency tree (Babel, etc.) for
 * projects that don't use JSX.
 */
export function VueJsxPlugin (nuxt: Nuxt, options?: Options): Plugin[] {
  let resolvedPlugin: Plugin | undefined
  let installPromise: Promise<Plugin | undefined> | undefined
  let installFailed = false
  let resolvedConfig: ResolvedConfig

  function loadPlugin (): Promise<Plugin | undefined> {
    if (resolvedPlugin) {
      return Promise.resolve(resolvedPlugin)
    }
    if (installFailed) {
      return Promise.resolve(undefined)
    }

    // Deduplicate concurrent calls while install is in progress
    installPromise ||= _loadPlugin()
    return installPromise
  }

  async function _loadPlugin (): Promise<Plugin | undefined> {
    const result = await ensureDependencyInstalled('@vitejs/plugin-vue-jsx', {
      rootDir: nuxt.options.rootDir,
      searchPaths: nuxt.options.modulesDir,
      from: import.meta.url,
    })

    if (!result) {
      installFailed = true
      bundlerDiagnostics.NUXT_B7008({ installCommand: await getAddDependencyCommand('@vitejs/plugin-vue-jsx', nuxt.options.rootDir, { dev: true }) })
      return undefined
    }

    const { default: viteJsxPlugin } = await import('@vitejs/plugin-vue-jsx')
    resolvedPlugin = viteJsxPlugin(nuxt.options.experimental.decorators
      ? { ...options, babelPlugins: [...options?.babelPlugins ?? [], decoratorsSyntaxPlugin] }
      : options)

    // Replay configResolved so the real plugin captures HMR/sourcemap state
    if (resolvedConfig && typeof resolvedPlugin.configResolved === 'function') {
      resolvedPlugin.configResolved.call({} as any, resolvedConfig)
    }

    return resolvedPlugin
  }

  const transformPlugin: Plugin = {
    name: 'nuxt:vue-jsx',
    configResolved (config) {
      resolvedConfig = config
    },
    transform: {
      order: 'pre',
      filter: {
        id: {
          include: [JSX_RE],
        },
      },
      async handler (code, id, transformOptions) {
        return handlerOf(await loadPlugin(), 'transform')?.call(this, code, id, transformOptions)
      },
    },
  }

  const virtualPlugin: Plugin = {
    name: 'nuxt:vue-jsx-virtual',
    resolveId: {
      filter: {
        id: {
          include: [VUE_JSX_VIRTUAL_RE],
        },
      },
      async handler (id, importer, options) {
        return handlerOf(await loadPlugin(), 'resolveId')?.call(this, id, importer, options)
      },
    },
    load: {
      filter: {
        id: {
          include: [VUE_JSX_VIRTUAL_RE],
        },
      },
      async handler (id, loadOptions) {
        return handlerOf(await loadPlugin(), 'load')?.call(this, id, loadOptions)
      },
    },
  }

  return [transformPlugin, virtualPlugin]
}
