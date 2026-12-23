import type { AppServerEnvironmentOptions, Nuxt, NuxtBuildOutputs, RsbuildConfig, RsbuildPlugin, ViteConfig, VitePlugin, WebpackConfig, WebpackPluginInstance } from '@nuxt/schema'
import { useNuxt } from './context.ts'
import { toArray } from './utils.ts'
import { resolveAlias } from './resolve.ts'
import { getUserCaller, warn } from './internal/trace.ts'
import { kitDiagnostics } from './diagnostics/kit-api.ts'

type Arrayable<T> = T | T[]
type Thenable<T> = T | Promise<T>
type RspackCompatiblePluginInstance = {
  apply: (...args: any[]) => void
  [k: string]: any
}
type PluginOrGetter<T> = Arrayable<T> | (() => Thenable<Arrayable<T>>)
type ScopedEnvironment = Parameters<NonNullable<VitePlugin['applyToEnvironment']>>[0]

export type { AppServerEnvironmentOptions }

async function resolvePlugins<T> (pluginOrGetter: PluginOrGetter<T>): Promise<T[]> {
  return toArray(typeof pluginOrGetter === 'function' ? await (pluginOrGetter as () => Thenable<Arrayable<T>>)() : pluginOrGetter)
}

const insertMethod = (options?: { prepend?: boolean }) => options?.prepend ? 'unshift' as const : 'push' as const

export interface ExtendConfigOptions {
  /**
   * Install plugin on dev
   * @default true
   */
  dev?: boolean
  /**
   * Install plugin on build
   * @default true
   */
  build?: boolean
  /**
   * Install plugin on server side
   * @default true
   */
  server?: boolean
  /**
   * Install plugin on client side
   * @default true
   */
  client?: boolean
  /**
   * Prepends the plugin to the array with `unshift()` instead of `push()`.
   */
  prepend?: boolean
  /**
   * Install the plugin only in these environments, instead of the app's default ones.
   * `server` and `client` still apply on top, as does the plugin's own environment scoping.
   * @remarks With Vite, hooks shared by all environments, such as `config` and `configureServer`, still run.
   * @remarks This is not used for builders like webpac that only have `client` and `ssr` builds.
   */
  env?: string | string[]
}

// eslint-disable-next-line @typescript-eslint/no-empty-object-type
export interface ExtendWebpackConfigOptions extends ExtendConfigOptions {}

// eslint-disable-next-line @typescript-eslint/no-empty-object-type
export interface ExtendRsbuildConfigOptions extends Omit<ExtendConfigOptions, 'server' | 'client' | 'prepend' | 'env'> {}

export interface ExtendViteConfigOptions extends Omit<ExtendConfigOptions, 'server' | 'client' | 'env'> {
  /**
   * Extend server Vite configuration
   * @default true
   * @deprecated calling \`extendViteConfig\` with only server/client environment is deprecated.
   * Nuxt 5+ uses the Vite Environment API which shares a configuration between environments.
   * You can likely use a Vite plugin to achieve the same result.
   */
  server?: boolean
  /**
   * Extend client Vite configuration
   * @default true
   * @deprecated calling \`extendViteConfig\` with only server/client environment is deprecated.
   * Nuxt 5+ uses the Vite Environment API which shares a configuration between environments.
   * You can likely use a Vite plugin to achieve the same result.
   */
  client?: boolean
}

const extendWebpackCompatibleConfig = (builder: 'rspack' | 'webpack') => (fn: ((config: WebpackConfig) => Thenable<void>), options: ExtendWebpackConfigOptions = {}) => {
  const nuxt = useNuxt()

  if (options.dev === false && nuxt.options.dev) {
    return
  }
  if (options.build === false && !nuxt.options.dev) {
    return
  }

  const allows = createEnvironmentFilter(options, nuxt)
  nuxt.hook(`${builder}:config`, async (configs) => {
    // webpack and rspack name their server build `server`.
    // Rsbuild names it `ssr`, and may also have an extra environment called `server`.
    const aliasesServer = nuxt.options.builder !== '@nuxt/rsbuild-builder'
    const environmentName = (name: string) => aliasesServer && name === 'server' ? 'ssr' : name
    const selected = configs.filter(config => config.name && allows(environmentName(config.name), !isNodeTarget(config.target)))
    const client = selected.filter(config => config.name === 'client')
    for (const config of [...selected.filter(config => config.name !== 'client'), ...client]) {
      await fn(config)
    }
  })
}

type ExtendWebpacklikeConfig = (fn: (config: WebpackConfig) => void, options?: ExtendWebpackConfigOptions) => void

/**
 * Extend webpack config
 *
 * The fallback function might be called multiple times
 * when applying to both client and server builds.
 */
export const extendWebpackConfig: ExtendWebpacklikeConfig = extendWebpackCompatibleConfig('webpack')
/**
 * Extend rspack config
 *
 * The fallback function might be called multiple times
 * when applying to both client and server builds.
 */
export const extendRspackConfig: ExtendWebpacklikeConfig = extendWebpackCompatibleConfig('rspack')

/**
 * Extend Rsbuild config
 *
 * The configuration contains a `client` and an `ssr` environment, which can be
 * configured individually with `config.environments`.
 */
export function extendRsbuildConfig (fn: ((config: RsbuildConfig) => Thenable<void>), options: ExtendRsbuildConfigOptions = {}): void {
  const nuxt = useNuxt()

  if (options.dev === false && nuxt.options.dev) {
    return
  }
  if (options.build === false && !nuxt.options.dev) {
    return
  }

  nuxt.hook('rsbuild:config', config => fn(config))
}

/**
 * Extend Vite config
 */
export function extendViteConfig (fn: ((config: ViteConfig) => Thenable<void>), options: ExtendViteConfigOptions = {}): (() => void) | undefined {
  const nuxt = useNuxt()

  if (options.dev === false && nuxt.options.dev) {
    return
  }
  if (options.build === false && !nuxt.options.dev) {
    return
  }

  // eslint-disable-next-line @typescript-eslint/no-deprecated
  if (options.server === false || options.client === false) {
    const caller = getUserCaller()
    const explanation = caller ? ` (used at \`${resolveAlias(caller.source)}:${caller.line}:${caller.column}\`)` : ''
    const warning = `[@nuxt/kit] calling \`extendViteConfig\` with only server/client environment is deprecated${explanation}. Nuxt 5+ will use the Vite Environment API which shares a configuration between environments. You can likely use a Vite plugin to achieve the same result.`
    warn(warning)
  }

  // Call fn() only once
  return nuxt.hook('vite:extend', ({ config }) => fn(config))
}

/**
 * Append webpack plugin to the config.
 */
export function addWebpackPlugin (pluginOrGetter: PluginOrGetter<WebpackPluginInstance>, options?: ExtendWebpackConfigOptions): void {
  extendWebpackConfig(async (config) => {
    config.plugins ||= []
    config.plugins[insertMethod(options)](...await resolvePlugins(pluginOrGetter))
  }, options)
}
/**
 * Append rspack plugin to the config.
 */
export function addRspackPlugin (pluginOrGetter: PluginOrGetter<RspackCompatiblePluginInstance>, options?: ExtendWebpackConfigOptions): void {
  extendRspackConfig(async (config) => {
    config.plugins ||= []
    config.plugins[insertMethod(options)](...await resolvePlugins(pluginOrGetter))
  }, options)
}

/**
 * Append Rsbuild plugin to the config.
 *
 * The plugin is registered for all environments, unless `client: false`, `server: false` or `env` is passed.
 * Server plugins also go to environments declared with `addAppServerEnvironment()`.
 * Only environments that already exist in `config.environments` when the plugin is added receive it.
 */
export function addRsbuildPlugin (pluginOrGetter: PluginOrGetter<RsbuildPlugin>, options: ExtendConfigOptions = {}): void {
  if (options.server === false && options.client === false) {
    return
  }

  const allows = createEnvironmentFilter(options, useNuxt())

  extendRsbuildConfig(async (config) => {
    const method = insertMethod(options)
    const plugins = await resolvePlugins(pluginOrGetter)

    // Rsbuild applies plugins scoped to an environment after the global ones, so these stay global
    if (options.env === undefined && options.server !== false && options.client !== false) {
      config.plugins ||= []
      config.plugins[method](...plugins)
      return
    }

    for (const [name, environmentConfig] of Object.entries(config.environments ?? {})) {
      // Rsbuild merges the root options into each environment after this hook runs
      const target = environmentConfig.output?.target ?? config.output?.target
      if (allows(name, target !== 'node')) {
        environmentConfig.plugins ||= []
        environmentConfig.plugins[method](...plugins)
      }
    }
  }, options)
}

/**
 * Append Vite plugin to the config.
 *
 * The plugin applies to the app's environments (`client`, `ssr` and those declared with `addAppServerEnvironment()`), unless `env` names others.
 */
export function addVitePlugin (pluginOrGetter: PluginOrGetter<VitePlugin>, options: ExtendConfigOptions = {}): void {
  const nuxt = useNuxt()

  if (options.dev === false && nuxt.options.dev) {
    return
  }
  if (options.build === false && !nuxt.options.dev) {
    return
  }

  const allows = createEnvironmentFilter(options, nuxt)
  const isIsomorphic = options.server !== false && options.client !== false
  // per-build injection without the environment API
  const inject = options.env === undefined
    ? { client: options.server === false, server: options.client === false }
    : { client: allows('client', true), server: allows('ssr', false) }
  let needsEnvInjection = false

  nuxt.hook('vite:extend', async ({ config }) => {
    config.plugins ||= []

    const plugin = await resolvePlugins(pluginOrGetter)
    const method = insertMethod(options)

    // Without the environment API `applyToEnvironment` is ignored, so an isomorphic
    // plugin can be added as-is and anything else has to be injected per environment.
    if (!config.environments?.ssr || !config.environments.client) {
      if (options.env !== undefined) {
        const unsupported = toArray(options.env).filter(name => name !== 'client' && name !== 'ssr')
        if (unsupported.length) {
          kitDiagnostics.NUXT_B8032({ environments: unsupported.map(name => `\`${name}\``).join(', ') })
        }
        needsEnvInjection = inject.client || inject.server
      } else if (isIsomorphic) {
        config.plugins[method](...plugin)
      } else {
        needsEnvInjection = true
      }
      return
    }

    const isAllowed = ({ name, config }: ScopedEnvironment) => allows(name, config.consumer === 'client')
    // isomorphic plugins are normally just added to plugins, so only force when `prepend` is set
    const defaultEnforce = isIsomorphic ? (options?.prepend ? 'pre' : undefined) : (options?.prepend ? 'pre' : 'post')

    config.plugins[method](...plugin.map(p => scopeToEnvironments(p, defaultEnforce, isAllowed)))
  })

  nuxt.hook('vite:extendConfig', async (config, env) => {
    if (!needsEnvInjection) {
      return
    }
    const plugin = await resolvePlugins(pluginOrGetter)
    const method = insertMethod(options)
    if ((env.isClient && inject.client) || (env.isServer && inject.server)) {
      config.plugins![method](...plugin)
    }
  })
}

/**
 * Declare a Vite environment as one that renders the Nuxt app on the server, so that plugins registered with `addVitePlugin()` for the server (auto-imports, components, `#build`) apply to it.
 * Call it before Vite resolves its config, for instance in a module's `setup`.
 */
export function addAppServerEnvironment (name: string, options: AppServerEnvironmentOptions = {}, nuxt: Nuxt = useNuxt()): void {
  if (name === 'client') {
    throw kitDiagnostics.NUXT_B8030({}, { method: 'error' })
  }
  if (name === 'ssr' && options.importProtection === false) {
    throw kitDiagnostics.NUXT_B8031({}, { method: 'error' })
  }
  (nuxt._appServerEnvironments ??= new Set()).add(name)
  // options left unset keep the value of an earlier declaration
  const declared = (nuxt._appServerEnvironmentOptions ??= new Map())
  const importProtection = options.importProtection ?? declared.get(name)?.importProtection
  declared.set(name, importProtection === undefined ? {} : { importProtection })
}

/**
 * `addVitePlugin` has always scoped plugins to the app builds. Builders can contribute
 * further environments (Nitro adds `nitro`, and one per service), so a plugin registered
 * here has to opt out of any environment it wasn't registered for. The check runs per
 * environment as Vite resolves them, so environments added after the plugin was
 * registered are still excluded, unless they have been declared as app server
 * environments by then.
 *
 * The plugin is returned as a top-level plugin rather than nested behind a wrapper
 * so that Vite still applies `apply`, sorts by `enforce`, calls server-level hooks
 * like `configureServer`, and exposes any extra properties the plugin declares
 * (`api`, and whatever tooling scanning `config.plugins` looks for) as usual.
 */
function scopeToEnvironments (plugin: VitePlugin, defaultEnforce: VitePlugin['enforce'], isAllowed: (environment: ScopedEnvironment) => boolean): VitePlugin {
  const { applyToEnvironment } = plugin
  return {
    ...plugin,
    enforce: plugin.enforce ?? defaultEnforce,
    applyToEnvironment (environment) {
      if (!isAllowed(environment)) {
        return false
      }
      return applyToEnvironment ? applyToEnvironment(environment) : true
    },
  }
}

function createEnvironmentFilter (options: ExtendConfigOptions, nuxt: Nuxt): (name: string, isClient: boolean) => boolean {
  const named = options.env === undefined ? undefined : new Set(toArray(options.env))
  return (name, isClient) => {
    // Nitro's own environments, one per service, are never app server environments
    const isAppServer = name === 'ssr' || !!nuxt._appServerEnvironments?.has(name)
    if (named ? !named.has(name) : name !== 'client' && !isAppServer) {
      return false
    }
    const onClient = name === 'client' || (!isAppServer && isClient)
    return onClient ? options.client !== false : options.server !== false
  }
}

function isNodeTarget (target: WebpackConfig['target']): boolean {
  return toArray(target ?? []).some(value => typeof value === 'string' && /^(?:async-)?node/.test(value))
}

interface AddBuildPluginFactory {
  vite?: () => Thenable<Arrayable<VitePlugin>>
  webpack?: () => Thenable<Arrayable<WebpackPluginInstance>>
  rsbuild?: () => Thenable<Arrayable<RsbuildPlugin>>
  rspack?: () => Thenable<Arrayable<RspackCompatiblePluginInstance>>
}

export function addBuildPlugin (pluginFactory: AddBuildPluginFactory, options?: ExtendConfigOptions): void {
  if (pluginFactory.vite) {
    addVitePlugin(pluginFactory.vite, options)
  }

  if (pluginFactory.webpack) {
    addWebpackPlugin(pluginFactory.webpack, options)
  }

  // The Rsbuild builder applies Rspack plugins in the order they are added, which the transforms of Nuxt rely on,
  // while Rsbuild applies plugins scoped to an environment after all other plugins.
  if (pluginFactory.rspack) {
    addRspackPlugin(pluginFactory.rspack, options)
  } else if (pluginFactory.rsbuild) {
    addRsbuildPlugin(pluginFactory.rsbuild, options)
  }
}

/**
 * Set the build output for the given key. See {@link NuxtBuildOutputs}.
 */
export function setBuildOutput<K extends keyof NuxtBuildOutputs> (key: K, provider: NuxtBuildOutputs[K], nuxt: Nuxt = useNuxt()): void {
  nuxt.buildOutputs[key] = provider
}
