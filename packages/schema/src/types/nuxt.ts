import type { AsyncLocalStorage } from 'node:async_hooks'
import type { NuxtHookRegistry } from './hookable.ts'
import type { NuxtIgnoreMatcher } from './ignore.ts'
import type { NuxtModule } from './module.ts'
import type { NuxtHooks, NuxtLayout, NuxtMiddleware, NuxtPage, WatchEvent } from './hooks.ts'
import type { Component } from './components.ts'
import type { CSPSourceDirective } from './csp.ts'
import type { NuxtOptions, NuxtServerBuilder } from './config.ts'
import type { NuxtDebugContext } from './debug.ts'
import type { Import } from 'unimport'
import type { BuildEnvironment } from 'vite'

export interface NuxtPlugin {
  src: string
  mode?: 'all' | 'server' | 'client'
  /**
   * This allows more granular control over plugin order and should only be used by advanced users.
   * Lower numbers run first, and user plugins default to `0`.
   *
   * Default Nuxt priorities can be seen at [here](https://github.com/nuxt/nuxt/blob/9904849bc87c53dfbd3ea3528140a5684c63c8d8/packages/nuxt/src/core/plugins/plugin-metadata.ts#L15-L34).
   */
  order?: number
  /**
   * @internal
   */
  name?: string
  /**
   * Left out of the generated plugin types.
   * @internal
   */
  _skipTypes?: boolean
}

// Internal type for simpler NuxtTemplate interface extension

type TemplateDefaultOptions = Record<string, any>

/**
 * A well-known input a template can declare it depends on:
 *
 * - `'pages'`: the contents of the files backing `app.pages`
 * - `'plugins'`: the contents of the files listed in `app.plugins`
 */
export type NuxtTemplateDependency = 'pages' | 'plugins'

/** A watched file event that may require regenerating templates. */
export interface NuxtTemplateChange {
  event: WatchEvent
  /** absolute path of the file the event was emitted for */
  path: string
}

export interface NuxtTemplate<Options = TemplateDefaultOptions> {
  /** resolved output file path (generated) */
  dst?: string
  /** The target filename once the template is copied into the Nuxt buildDir */
  filename?: string
  /** An options object that will be accessible within the template via `<% options %>` */
  options?: Options
  /** The resolved path to the source file to be template */
  src?: string
  /** Provided compile option instead of src */

  getContents?: (data: { nuxt: Nuxt, app: NuxtApp, options: Options }) => string | Promise<string>
  /** Write to filesystem */
  write?: boolean
  /**
   * The watched inputs the output of this template can depend on, beyond `nuxt.options` and the
   * resolved structure of the app (which files exist, and where).
   *
   * Set this to `[]` if the template never reads the contents of a watched file. In dev mode
   * Nuxt then skips recompiling it when a file changes without any file being added or removed.
   * List well-known keys (such as `'pages'` or `'plugins'`) if the template reads those sources,
   * or pass a function to decide per change.
   *
   * A template that declares nothing is regenerated on every change, unless it has a `src`, in
   * which case it is regenerated only when that source file changes.
   */
  dependsOn?: NuxtTemplateDependency[] | ((change: NuxtTemplateChange, ctx: { nuxt: Nuxt, app: NuxtApp, options: Options }) => boolean)
  /**
   * The source path of the template (to try resolving dependencies from).
   * @internal
   */
  _path?: string
}

export interface NuxtServerTemplate {
  /** The target filename once the template is copied into the Nuxt buildDir */
  filename: string
  getContents: () => string | Promise<string>
}

export interface ResolvedNuxtTemplate<Options = TemplateDefaultOptions> extends NuxtTemplate<Options> {
  filename: string
  dst: string
  modified?: boolean
}

export interface NuxtTypeTemplate<Options = TemplateDefaultOptions> extends Omit<NuxtTemplate<Options>, 'write' | 'filename'> {
  filename: `${string}.d.ts`
  write?: true
}

type _TemplatePlugin<Options> = Omit<NuxtPlugin, 'src'> & NuxtTemplate<Options>
// eslint-disable-next-line @typescript-eslint/no-empty-object-type
export interface NuxtPluginTemplate<Options = TemplateDefaultOptions> extends _TemplatePlugin<Options> { }

export interface NuxtApp {
  mainComponent?: string | null
  rootComponent?: string | null
  errorComponent?: string | null
  dir: string
  extensions: string[]
  plugins: NuxtPlugin[]
  components: Component[]
  layouts: Record<string, NuxtLayout>
  middleware: NuxtMiddleware[]
  templates: NuxtTemplate[]
  configs: string[]
  pages?: NuxtPage[]
}

/**
 * Build artifacts consumed by the Nitro server runtime via `nuxt/*` subpath imports.
 *
 * Builders populate this with the `setBuildOutput()` kit helper. Each key is a
 * (possibly async) function returning the module body as a string.
 */
export interface NuxtBuildOutputs {
  /** Module body re-exporting the SSR app entry. */
  serverEntry: () => string | Promise<string>
  /**
   * Module body for the per-component SSR styles map, plus an `inlinedCSS`
   * named export mapping each emitted CSS file whose `<link>` may be dropped at
   * render time to the groups of module IDs that inline its contents. Defaults
   * to an empty map for both.
   */
  ssrStyles: () => string | Promise<string>
  /** Serialized client manifest for `vue-bundle-renderer`. */
  clientManifest: () => string | Promise<string>
  /** Serialized precomputed client dependency data for `vue-bundle-renderer`. */
  clientPrecomputed: () => string | Promise<string>
  /** Module body exporting the hashed entry chunk filename for import maps. */
  entryChunkName: () => string | Promise<string>
  /** Module body exporting the entry module IDs used for inline style extraction. */
  entryIds: () => string | Promise<string>
  /** Module body exporting build-time Subresource Integrity hashes keyed by client asset file path. */
  sriHashes: () => string | Promise<string>
}

/**
 * Where the configured server builder writes its output.
 *
 * Every path is a function rather than a string because a builder may only know its
 * paths once it has initialised: Nitro's output directory depends on the resolved
 * preset, and can still move afterwards. Call these from a hook that runs after `ready`.
 *
 * @internal
 */
export interface NuxtServerBuildOutput {
  /**
   * Absolute path to the root of the project the build belongs to, without a trailing
   * slash: where a deploy target's own configuration file lives and what the paths in it
   * are written relative to.
   *
   * This is the project root rather than a bundler's notion of a root, which need not be
   * the same directory: Nuxt points Vite's `root` at `srcDir`, so a target resolving its
   * configuration from there looks in the wrong place.
   */
  root: () => string
  /** Absolute path to the build output directory, without a trailing slash. */
  dir: () => string
  /**
   * Absolute path to the directory of deployable static assets within the output,
   * without a trailing slash.
   */
  publicDir: () => string
  /**
   * Absolute path to the directory of built server artifacts within the output,
   * without a trailing slash.
   */
  serverDir?: () => string
}

/**
 * Where the app builder leaves the artifacts a server build consumes, for a server builder
 * that bundles or serves them from disk rather than through the `nuxt/*` module bodies of
 * {@link NuxtBuildOutputs}.
 *
 * Paths are functions because the app builder may only know them once its configuration is
 * resolved.
 *
 * @internal
 */
export interface NuxtServerBuildInput {
  /** Absolute path to the SSR entry the app builder emits, the input of a server bundle. */
  serverEntry: () => string
  /** Absolute path to the directory the SSR build's chunks land in. */
  serverDir: () => string
  /** Absolute path to the directory the client build's assets land in. */
  clientDir: () => string
  /** Absolute path to the client manifest `vue-bundle-renderer` renders against. */
  clientManifest: () => string
}

/**
 * What a server builder can do, so consumers need not infer it from its name.
 *
 * @internal
 */
export interface NuxtServerBuildCapabilities {
  /** Whether the build produces a server runtime. `false` for a static-only build. */
  server: boolean
  /** Whether the builder provides a dev server on `nuxt.server`. */
  dev: boolean
}

/**
 * Module specifiers the server build resolves its runtime from. A server builder that is
 * not backed by Nitro points these at its own implementations.
 *
 * @internal
 */
export interface NuxtServerBuildRuntime {
  /**
   * Exports `fetch`, used to back `$fetch` on the server. A request for a path (`/...`) is
   * handled in-process. Omitted by a runtime that installs its own `$fetch` on `globalThis`
   * rather than exposing a module to import from.
   */
  fetch?: string
  /** Exports `useRuntimeConfig`. */
  runtimeConfig: string
  /**
   * Exports the implementations backing `nuxt/server`, which the server build resolves that
   * subpath to. Omitted by a runtime with nothing to add to the web-standard implementations
   * Nuxt ships, which the subpath resolves to otherwise.
   *
   * Every value `nuxt/server` exports must be exported here too: the types come from the
   * `nuxt` package either way, so a missing export is a runtime error, not a type error.
   */
  server?: string
  /**
   * Exports `fetch`, a web-standard handler serving the built application, for a deploy
   * target that runs the build in a worker or on a platform that hands it a `Request`. Only
   * resolvable once the build producing it has run, and omitted by a runtime whose output is
   * not importable as a module.
   */
  handler?: string
}

/**
 * How to preview the build output locally.
 *
 * @internal
 */
export interface NuxtServerBuildPreview {
  /** Shell command that starts the built server, when there is one to start. */
  command?: () => string | undefined
  /** Directory to serve statically when there is no server to start. */
  staticDir?: () => string
}

/**
 * How to deploy the build output.
 *
 * @internal
 */
export interface NuxtServerBuildDeploy {
  /**
   * Shell command that deploys the build with the deploy target's own tooling, such as
   * `npx wrangler --cwd .output pages deploy`, when the target has one. Runs from `rootDir`
   * (`output.root()`), and the paths in it are relative to that directory.
   */
  command?: () => string | undefined
}

/**
 * A description of the build the configured `server.builder` produces, for consumers
 * (the Nuxt CLI, deployment tooling) that need to know what was built and where without
 * reaching for a Nitro instance.
 *
 * **Experimental and not public API.** The shape is exported from `@nuxt/schema/internal`
 * and read and written with the `useServerBuild()` / `setServerBuild()` helpers from
 * `@nuxt/kit/internal`, and will change without a major release while the second server
 * builder (`@nuxt/vite-server`) is being built out.
 *
 * @internal
 */
export interface NuxtServerBuild {
  /**
   * Stable identifier for the builder implementation, such as `nitro` or `vite`.
   * Defaults to the configured `server.builder` specifier.
   */
  name: string
  /** Human-readable name of the builder, for CLI output. Defaults to `name`. */
  label?: string
  /**
   * Deploy target within the builder: a Nitro preset, or a Vite deploy target. Read on
   * access, as a builder may resolve it during its own initialisation.
   */
  target?: () => string | undefined
  /** What to call the `target` axis when printing it, such as `preset`. */
  targetLabel?: string
  /**
   * Whether the server build is a pass of its own, run by the server builder, rather than
   * an environment of the app builder's build. A builder that builds separately also hosts
   * the dev server, and reads the client manifest from disk rather than from the app
   * builder's own build.
   *
   * Resolved by Nuxt before modules run: `false` when the app builder can host a server
   * environment and the server builder can build as one, otherwise `true`.
   */
  buildsSeparately: boolean
  /**
   * The auto-imports available in the server program, when the builder provides any. Read by
   * the app layer to work out which of its own auto-imports also resolve on the server, so it
   * can type the shared context without naming a particular server runtime.
   */
  imports?: () => Promise<Import[]>
  /**
   * Render the ambient declarations of the server auto-imports, leaving out the values named in
   * `exclude`. Read by the app layer to declare them in the app program, which loads server
   * handlers for the generated route types, alongside the app's own auto-imports.
   */
  declarations?: (exclude: ReadonlySet<string>) => Promise<string>
  input: NuxtServerBuildInput
  output: NuxtServerBuildOutput
  capabilities: NuxtServerBuildCapabilities
  runtime: NuxtServerBuildRuntime
  preview?: NuxtServerBuildPreview
  deploy?: NuxtServerBuildDeploy
  /**
   * Whether the `ssr` environment output restored by a build cache hit can be used as is.
   * When omitted, or when it resolves to `false`, the `ssr` environment builds again.
   */
  canReuseSsrBuild?: (environment: BuildEnvironment) => Promise<boolean>
  /**
   * Cache key for the server build output when it can be safely restored without re-bundling
   * (e.g. non-static builds without prerendering). Returns `undefined` to bypass server output caching.
   */
  getServerBuildCacheKey?: (environment: BuildEnvironment) => Promise<string | undefined>
}

export interface AppServerEnvironmentOptions {
  /**
   * Apply the import protection of the Vue app to the environment.
   *
   * @default true
   * @remarks `false` leaves imports such as `nuxt/server` unchecked in the environment.
   */
  importProtection?: boolean
}

export interface Nuxt {
  // Private fields.
  '__name': string
  '_version': string
  '_ignore'?: NuxtIgnoreMatcher
  '_dependencies'?: Set<string>
  '~runtimeDependencies'?: string[]
  '_debug'?: NuxtDebugContext
  /**
   * Performance profiler instance, available when `debug.perf` is enabled.
   * @internal
   */
  '_perf'?: {
    startPhase: (name: string) => void
    endPhase: (name?: string) => void
    collectModuleTimings: (modules: Array<{ meta?: { name?: string }, timings?: Record<string, number | undefined> }>) => void
    recordBundlerPluginHook: (pluginName: string, hookName: string, durationMs: number, startTime?: number) => void
    timeBundlerHook: <T>(pluginName: string, hookName: string, ctx: unknown, run: (ctx: any) => T) => T
    printReport: (options?: { title?: string }) => void
    writeReport: (buildDir: string, options?: { quiet?: boolean }) => string
    dispose: () => void
  }
  /** Async local storage for current running Nuxt module instance. */
  '_asyncLocalStorageModule'?: AsyncLocalStorage<NuxtModule>

  /**
   * The Node HTTP, HTTPS or HTTP/2 server the dev server is listening on, captured from the
   * `listen` hook. Builders use it to attach their HMR websocket to the same
   * server (and therefore the same port and certificate) as the app.
   * @internal
   */
  '_devServerListener'?: import('node:http').Server | import('node:https').Server | import('node:http2').Http2SecureServer
  /**
   * Names of the bundler environments that build the app for the server, beyond `ssr`.
   * Plugins registered with `addVitePlugin()` apply to these too, so that an environment a deploy target owns can bundle the app.
   * Registered with `addAppServerEnvironment()`, by the server builder or by a module that adds an environment rendering the app.
   * Nitro's own environments are runtimes of their own and are never registered.
   * @internal
   */
  '_appServerEnvironments'?: Set<string>
  /**
   * Options given to `addAppServerEnvironment()`, by environment name.
   * Names added to `_appServerEnvironments` directly have no entry.
   * @internal
   */
  '_appServerEnvironmentOptions'?: Map<string, AppServerEnvironmentOptions>
  /**
   * Name the builder gives the build that renders the app on the server.
   * Builders other than webpack and rspack set it before calling their config hooks.
   * @default 'server'
   * @internal
   */
  '_appServerBuildName'?: string
  /**
   * Module options functions collected from moduleDependencies.
   * @internal
   */
  '_moduleOptionsFunctions'?: Map<string | NuxtModule, Array<() => { defaults?: Record<string, unknown>, overrides?: Record<string, unknown> }>>
  /**
   * State the client build keeps in memory for the server build, saved and restored by the build cache.
   * @internal
   */
  '_clientBuildState'?: Map<string, { save: () => unknown, restore: (state: any) => void }>
  /**
   * CSP sources registered by modules with `addCspSources()`, by directive.
   * @internal
   */
  '_cspSources'?: Map<CSPSourceDirective, Set<string>>
  /**
   * ID of each CSP route rule, by method and normalized path.
   * @internal
   */
  '_cspRuleIds'?: Map<string, number>

  /**
   * The client build, while it runs alongside the server build.
   * @internal
   */
  '_clientBuild'?: Promise<void>
  /**
   * Files read by the build that the build cache validates before it reuses the build, by environment name.
   * @internal
   */
  '_buildInputs'?: Map<string, Set<string>>
  /**
   * When the build started, as recorded in the app manifest. A build cache hit restores it with the build id.
   * @internal
   */
  '_buildTimestamp'?: number

  /**
   * The configured server builder, loaded before modules are installed. `name` is the
   * configured specifier, or `custom` for a builder given as an object. `routeRulesMatching` is
   * the route-rule matching the builder exports, if any.
   * @internal
   */
  '_serverBuilder'?: NuxtServerBuilder & { name: string, routeRulesMatching?: unknown }

  /** The resolved Nuxt configuration. */
  'options': NuxtOptions
  'hooks': NuxtHookRegistry<NuxtHooks>
  'hook': Nuxt['hooks']['hook']
  'callHook': Nuxt['hooks']['callHook']
  'addHooks': Nuxt['hooks']['addHooks']
  'runWithContext': <T extends (...args: any[]) => any>(fn: T) => ReturnType<T>

  'ready': () => Promise<void>
  'close': () => Promise<void>

  /** The production or development server. */
  'server'?: any

  'vfs': Record<string, string>

  'apps': Record<string, NuxtApp>

  'buildOutputs': NuxtBuildOutputs

  /**
   * A description of the build the configured server builder produces.
   *
   * @internal
   */
  'serverBuild': NuxtServerBuild
}
