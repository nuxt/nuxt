import type { KeepAliveProps, TransitionProps, AppConfig as VueAppConfig } from 'vue'
import type { Plugin as VitePluginType, ServerOptions as ViteServerOptions, UserConfig as ViteUserConfig } from 'vite'
import type { Configuration as WebpackConfiguration, WebpackPluginInstance as WebpackPluginInstanceType } from 'webpack'
import type { Options as VuePluginOptions } from '@vitejs/plugin-vue'
import type { Options as VueJsxPluginOptions } from '@vitejs/plugin-vue-jsx'
import type { RsbuildConfig as RsbuildConfigType, RsbuildPlugin as RsbuildPluginType } from '@rsbuild/core'
import type { PluginVueOptions as RsbuildVuePluginOptions } from '@rsbuild/plugin-vue'
import type { RouteLocationNormalizedGeneric } from 'vue-router'
import type { CompatibilityDates } from 'compatx'
import type { SnakeCase } from './case.ts'
import type { NuxtConfigLayer, NuxtConfigLayerMeta } from './layers.ts'
import type { ConfigSchema } from './schema.ts'
import type { Nuxt } from './nuxt.ts'
import type { AppHeadMetaObject } from './head.ts'
import type { AppConfigSchemaEntry, RuntimeConfigSchemaEntry } from './runtime-config.ts'
import type { ComponentsOptions } from './components.ts'
import type { NuxtCompilerOptions } from './compiler.ts'
import type { ImportsOptions } from './imports.ts'
import type { NuxtDebugOptions } from './debug.ts'
import type { NuxtModule } from './module.ts'
import type { ResolvedNitroLegacyOptions, ServerApi } from './nitro.ts'

/**
 * Bundler types re-exported for the utilities that extend a bundler's own configuration.
 *
 * Authoring a Vite, webpack or Rsbuild plugin is not possible without the bundler's types, so these are a
 * deliberate exception to Nuxt owning its public types: `@nuxt/kit` takes them from here rather
 * than importing the bundlers itself.
 */
export type VitePlugin = VitePluginType
export type WebpackConfig = WebpackConfiguration
export type WebpackPluginInstance = WebpackPluginInstanceType
export type RsbuildConfig = RsbuildConfigType
export type RsbuildPlugin = RsbuildPluginType

// eslint-disable-next-line @typescript-eslint/no-unsafe-function-type
type DeepPartial<T> = T extends Function ? T : T extends Record<string, any> ? { [P in keyof T]?: DeepPartial<T[P]> } : T

export type UpperSnakeCase<S extends string> = Uppercase<SnakeCase<S>>

const message: symbol = Symbol('message')
export type RuntimeValue<T, B extends string> = T & { [message]?: B } | T
type Overrideable<T extends Record<string, any>, Path extends string = ''> = {
  -readonly [K in keyof T]?: K extends string
    ? unknown extends T[K]
      ? unknown
      : T[K] extends Record<string, unknown>
        ? RuntimeValue<Overrideable<T[K], `${Path}_${UpperSnakeCase<K>}`>, `You can override this value at runtime with NUXT${Path}_${UpperSnakeCase<K>}`> | RuntimeConfigSchema<T[K]>
        : RuntimeValue<T[K], `You can override this value at runtime with NUXT${Path}_${UpperSnakeCase<K>}`> | RuntimeConfigSchema<T[K]>
    : K extends number
      ? T[K]
      : never
}

type RuntimeConfigSchemaResult<Output> =
  | { readonly value: Output, readonly issues?: undefined }
  | { readonly issues: ReadonlyArray<{ readonly message: string, readonly path?: ReadonlyArray<PropertyKey | { readonly key: PropertyKey }> | undefined }> }

/**
 * A [Standard Schema](https://standardschema.dev) that can also be converted to JSON Schema
 * ([Standard JSON Schema](https://standardschema.dev/json-schema)), for describing a runtime config
 * or app config value.
 *
 * Zod and ArkType schemas implement it directly; wrap a Valibot schema with `toStandardJsonSchema()`
 * from `@valibot/to-json-schema`.
 */
export interface RuntimeConfigSchema<Output = unknown> {
  readonly '~standard': {
    readonly version: 1
    readonly vendor: string
    readonly validate: (value: unknown) => RuntimeConfigSchemaResult<Output> | Promise<RuntimeConfigSchemaResult<Output>>
    readonly jsonSchema: {
      readonly input: (options: { readonly target: 'draft-2020-12' }) => Record<string, unknown>
      readonly output: (options: { readonly target: 'draft-2020-12' }) => Record<string, unknown>
    }
    readonly types?: { readonly input: unknown, readonly output: Output } | undefined
  }
}

// Runtime Config

type RuntimeConfigNamespace = Record<string, unknown>

// eslint-disable-next-line @typescript-eslint/no-empty-object-type
export interface PublicRuntimeConfig extends RuntimeConfigNamespace { }

/** Runtime configuration of the app itself, set at build time from `app` and `buildId`. */
export interface RuntimeConfigApp extends RuntimeConfigNamespace {
  /** The base path the app is served from. */
  baseURL: string
  /** The folder name for the built site assets, relative to `baseURL` (or `cdnURL` if set). */
  readonly buildAssetsDir: string
  /** An absolute URL the public folder is served from (production-only). */
  cdnURL: string
  /** Identifier of the current build, regenerated on every build. */
  readonly buildId: string
}

export interface RuntimeConfig extends RuntimeConfigNamespace {
  /** The application's root secret, overridable at runtime with `NUXT_APP_SECRET`. */
  appSecret: string
  public: PublicRuntimeConfig
  app: RuntimeConfigApp
}

// Avoid DeepPartial for some problematic config, including:
// - the server builder's config interface (#31908)
// - vite config interface (#4772)
// - rsbuild config interface
// - the config loader options, which contain `NuxtConfig` themselves

/**
 * User configuration in `nuxt.config` file
 */
export interface NuxtConfig extends DeepPartial<Omit<ConfigSchema, 'components' | 'vue' | 'vite' | 'rsbuild' | 'runtimeConfig' | 'appConfig' | 'webpack' | 'nitro' | '_loadOptions'>>, Partial<Pick<ConfigSchema, 'components' | 'vite' | 'nitro' | 'rsbuild' | '_loadOptions'>> {
  vue?: Omit<DeepPartial<ConfigSchema['vue']>, 'config'> & { config?: Partial<Filter<VueAppConfig, string | boolean>> }
  runtimeConfig?: Overrideable<RuntimeConfig> | RuntimeConfigSchema<Record<string, unknown>>
  /**
   * Additional app configuration, merged with `app.config` files as default values.
   *
   * Any value, or the whole app config, can be a {@link RuntimeConfigSchema}, which sets the type
   * of the value and its default.
   */
  appConfig?: AppConfigWithSchemas<SharedAppConfig> | RuntimeConfigSchema<Record<string, unknown>>
  webpack?: DeepPartial<ConfigSchema['webpack']> & {
    $client?: DeepPartial<ConfigSchema['webpack']>
    $server?: DeepPartial<ConfigSchema['webpack']>
  }
}

type AppConfigWithSchemas<T> = {
  [K in keyof T]?: AppConfigValueWithSchemas<T[K]> | RuntimeConfigSchema<T[K]>
}

type AppConfigValueWithSchemas<T> = T extends ((...args: any[]) => any) | readonly any[] ? T : T extends Record<string, any> ? AppConfigWithSchemas<T> : T

/**
 * Environment- and metadata-aware wrapper around a user configuration object, allowing
 * `$production`/`$development`/`$test`/`$env` overrides and a `$meta` layer descriptor
 * alongside the configuration itself.
 */
export type NuxtConfigInput<Config extends Record<string, any> = NuxtConfig> = Config & {
  $test?: Config
  $development?: Config
  $production?: Config
  $env?: Record<string, Config>
  $meta?: NuxtConfigLayerMeta
}

export interface DefineNuxtConfig<Config extends Record<string, any> = NuxtConfig> {
  (input: NuxtConfigInput<Config>): NuxtConfigInput<Config>
}

export interface NuxtBuilder {
  bundle: (nuxt: Nuxt) => Promise<void>
  /**
   * Optional. If provided and the user opts in via `experimental.watcher: 'builder'`,
   * Nuxt will call this instead of starting its own file watcher in dev mode,
   * allowing the builder to reuse its own watcher.
   *
   * The builder is expected to register its own `nuxt.hook('close', ...)` to
   * clean up any resources it allocates.
   */
  setupWatcher?: (nuxt: Nuxt) => Promise<void> | void
  /** What the app builder supports. Exported as `meta` beside `bundle`. */
  meta?: NuxtBuilderMeta
}

export interface NuxtBuilderMeta {
  /**
   * Whether the app builder can host the server build as an environment of its own build.
   * @default false
   */
  serverEnvironment?: boolean
}

export interface NuxtServerBuilder {
  bundle: (nuxt: Nuxt) => Promise<void>
  /**
   * What the server builder is. Exported as `meta` beside `bundle`. A builder without it is
   * treated as `{ serverApis: ['nuxt'], serverBuild: 'separate' }`, with no engine.
   */
  meta?: NuxtServerBuilderMeta
}

export interface NuxtServerBuilderMeta {
  /** The version of the server builder contract the builder was written for. */
  contract: number
  /** The server APIs module code can target on this builder, most preferred first. */
  serverApis: ServerApi[]
  /** The server engine the builder runs on, if any. */
  engine?: { name: 'nitro' | (string & {}), major: number }
  /**
   * Whether the builder builds its server as a pass of its own (`separate`), only as an
   * environment of the app builder's build (`environment`), or as either, depending on what the
   * app builder can host.
   */
  serverBuild: 'separate' | 'environment' | 'either'
}

type IsNamespace<T> = [T] extends [Record<string, any>]
  ? [T] extends [(...args: any[]) => any] ? false : [T] extends [any[]] ? false : true
  : false

type RequiredKeys<T> = { [K in keyof T]-?: Pick<T, K> extends Required<Pick<T, K>> ? K : never }[keyof T]

type RemovedKeys<T> = { [K in keyof T]-?: [T[K]] extends [never] ? K : never }[keyof T]

type OverrideProperty<T, Overrides, K extends keyof T> = K extends keyof Overrides
  ? IsNamespace<T[K]> extends true
    ? IsNamespace<Overrides[K]> extends true ? Override<T[K], Overrides[K]> : Overrides[K]
    : Overrides[K]
  : T[K]

/**
 * `T` with the properties of `Overrides` replacing its own. Nested objects are replaced
 * property by property, so `Overrides` only lists what differs. A property that is required in
 * `Overrides` is required in the result, and a property that is `never` in `Overrides` is removed.
 */
type Override<T, Overrides> = {
  [K in keyof T as K extends RequiredKeys<Overrides> | RemovedKeys<Overrides> ? never : K]: OverrideProperty<T, Overrides, K>
} & {
  [K in keyof T as K extends RemovedKeys<Overrides> ? never : K extends RequiredKeys<Overrides> ? K : never]-?: OverrideProperty<T, Overrides, K>
}

type WebpackLoaders = ConfigSchema['webpack']['loaders']

/** `webpack` as configured: `plugins` and the loader objects always exist, and the webpack and rspack builders apply the defaults. */
type ResolvedWebpackOptions = Partial<Omit<ConfigSchema['webpack'], 'loaders' | 'plugins'>> & {
  plugins: ConfigSchema['webpack']['plugins']
  loaders: { [K in keyof WebpackLoaders]: Partial<WebpackLoaders[K]> }
  $client?: Partial<ConfigSchema['webpack']>
  $server?: Partial<ConfigSchema['webpack']>
}

/** `vite` as resolved: the objects and arrays that modules write into always exist. */
type ResolvedViteOptions = ViteOptions & {
  plugins: NonNullable<ViteOptions['plugins']>
  define: NonNullable<ViteOptions['define']>
  resolve: NonNullable<ViteOptions['resolve']>
  vue: VuePluginOptions & {
    template: NonNullable<VuePluginOptions['template']>
    script: NonNullable<VuePluginOptions['script']>
  }
  optimizeDeps: NonNullable<ViteOptions['optimizeDeps']> & {
    include: string[]
    exclude: string[]
  }
  build: NonNullable<ViteOptions['build']>
  server: NonNullable<ViteOptions['server']>
}

/** Properties of `ConfigSchema` whose resolved value is narrower than the value accepted in `nuxt.config`. */
interface ResolvedConfigSchema {
  vue: { config?: Partial<Filter<VueAppConfig, string | boolean>> }
  components: ComponentsOptions
  modules: Array<NuxtModule<any> | string | [NuxtModule | string, Record<string, any>]>
  sourcemap: Required<Exclude<ConfigSchema['sourcemap'], boolean>>
  debug: NuxtDebugOptions | false
  builder: '@nuxt/vite-builder' | '@nuxt/webpack-builder' | '@nuxt/rsbuild-builder' | '@nuxt/rspack-builder' | (string & {}) | NuxtBuilder
  spaLoadingTemplate: string | boolean | null
  app: { viewTransition: ViewTransitionOptions }
  build: { analyze: Exclude<ConfigSchema['build']['analyze'], boolean> }
  postcss: { order: Exclude<ConfigSchema['postcss']['order'], string> }
  typescript: { builder: Exclude<ConfigSchema['typescript']['builder'], undefined> }
  future: { compatibilityVersion: 5 }
  features: { noScripts: Exclude<ConfigSchema['features']['noScripts'], true> }
  experimental: {
    payloadExtraction: Exclude<ConfigSchema['experimental']['payloadExtraction'], undefined>
    componentIslands: Exclude<ConfigSchema['experimental']['componentIslands'], 'local' | 'local+remote'>
    ssrStreaming: { enabled: boolean, botRegex: RegExp }
    parseErrorData: true
  }
  imports: Required<Pick<ImportsOptions, 'autoImport' | 'scan' | 'global' | 'polyfills' | 'dirs' | 'imports' | 'presets' | 'transform'>>
  pages: { enabled?: boolean, pattern?: string[] }
  compiler: Required<NuxtCompilerOptions>
  unhead: { legacy: never }
  routeRules: Exclude<ConfigSchema['routeRules'], undefined>
  tracingChannel: Exclude<ConfigSchema['tracingChannel'], true>
  nitroLegacy: ResolvedNitroLegacyOptions
  telemetry: { enabled?: boolean, [key: string]: any }
  devtools: { enabled: boolean, [key: string]: any }
  compatibilityDate: CompatibilityDates
  extends: never
  theme: never
}

/** Resolved options, available as `nuxt.options`. */
export interface NuxtOptions extends Override<Omit<ConfigSchema, 'webpack' | 'vite'>, ResolvedConfigSchema> {
  webpack: ResolvedWebpackOptions
  vite: ResolvedViteOptions
  _layers: readonly NuxtConfigLayer[]
  /** Schemas declared in `runtimeConfig` or with `updateRuntimeConfig()`. */
  _runtimeConfigSchemas?: RuntimeConfigSchemaEntry[]
  /** Schemas declared in `appConfig` or with `updateAppConfig()`. */
  _appConfigSchemas?: AppConfigSchemaEntry[]
}

export interface ViteConfig extends Omit<ViteUserConfig, 'publicDir'> {
  /** The path to the entrypoint for the Vite build. */
  entry?: string
  /**
   * Options passed to @vitejs/plugin-vue.
   * @see [@vitejs/plugin-vue](https://github.com/vitejs/vite-plugin-vue/tree/main/packages/plugin-vue)
   */
  vue?: VuePluginOptions

  /**
   * Options passed to @vitejs/plugin-vue-jsx.
   * @see [@vitejs/plugin-vue-jsx.](https://github.com/vitejs/vite-plugin-vue/tree/main/packages/plugin-vue-jsx)
   */
  vueJsx?: VueJsxPluginOptions

  /**
   * Warmup vite entrypoint caches on dev startup.
   *
   * In dev mode Nuxt crawls the client entry's import graph once Nitro has built, transforming
   * modules the browser is about to request. Set to `false` to skip this speculative work, which
   * also disables Vite's own entry warmup.
   * @default true
   */
  warmupEntry?: boolean

  /**
   * Use environment variables or top level `server` options to configure Nuxt server.
   */
  server?: Omit<ViteServerOptions, 'port' | 'host'>
  /**
   * Directly configuring the `vite.publicDir` option is not supported. Instead, set `dir.public`.
   *
   * You can read more in <https://nuxt.com/docs/5.x/api/nuxt-config#public>.
   * @deprecated
   */
  publicDir?: never
}

// eslint-disable-next-line @typescript-eslint/no-empty-object-type
export interface ViteOptions extends ViteConfig {}

export interface RsbuildOptions extends RsbuildConfig {
  /**
   * Options passed to @rsbuild/plugin-vue.
   *
   * `vueLoaderOptions` is merged on top of the `vue.compilerOptions`, `vue.transformAssetUrls` and `vue.propsDestructure` options.
   * @see [@rsbuild/plugin-vue](https://rsbuild.rs/plugins/list/plugin-vue)
   */
  vue?: RsbuildVuePluginOptions
}

// App Config
export interface CustomAppConfig {
  [key: string]: unknown
}

/**
 * User-authored `app.config.ts` input.
 */
export interface AppConfigInput {
  [key: string]: unknown
  /** @deprecated reserved */
  private?: never
  /** @deprecated reserved */
  nuxt?: never
  /** @deprecated reserved */
  nitro?: never
  /** @deprecated reserved */
  server?: never
}

// eslint-disable-next-line @typescript-eslint/no-unsafe-function-type
export type Serializable<T> = T extends Function ? never : T extends Promise<infer U> ? Serializable<U> : T extends string & {} ? T : T extends Record<string, any> ? { [K in keyof T]: Serializable<T[K]> } : T

type ValueOf<T> = T[keyof T]
type Filter<T extends Record<string, any>, V> = Pick<T, ValueOf<{ [K in keyof T]: NonNullable<T[K]> extends V ? K : never }>>

export interface NuxtAppConfig {
  head: Serializable<AppHeadMetaObject>
  layoutTransition: boolean | Serializable<TransitionProps>
  pageTransition: boolean | Serializable<TransitionProps>
  viewTransition?: ViewTransitionOptions['enabled'] | ViewTransitionOptions
  keepalive: boolean | Serializable<KeepAliveProps>
}

export interface AppConfig {
  [key: string]: unknown
}

/** App config available in shared and server contexts, excluding user `app.config` files. */
export interface SharedAppConfig {
  [key: string]: unknown
}

/**
 * The JSON Schema (draft 2020-12) of the app config values declared with a schema, passed to the
 * `schema:resolved` hook and written to `.nuxt/schema/nuxt.schema.json`.
 */
export interface NuxtJSONSchema {
  $schema: string
  type: 'object'
  properties: { appConfig: Record<string, unknown> }
  $defs?: Record<string, Record<string, unknown>>
}

export interface ViewTransitionOptions {
  enabled: boolean | 'always'
  types?: string[]
}

type ViewTransitionTypesFn = (to: RouteLocationNormalizedGeneric, from: RouteLocationNormalizedGeneric) => string[]

export interface ViewTransitionPageOptions {
  enabled?: boolean | 'always'
  types?: string[] | ViewTransitionTypesFn
  toTypes?: string[] | ViewTransitionTypesFn
  fromTypes?: string[] | ViewTransitionTypesFn
}
