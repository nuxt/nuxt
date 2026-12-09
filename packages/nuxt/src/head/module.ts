import { createHash } from 'node:crypto'
import { existsSync } from 'node:fs'
import { readFile } from 'node:fs/promises'
import { pathToFileURL } from 'node:url'
import { normalize, resolve } from 'pathe'
import { addBuildPlugin, addComponent, addPlugin, addTemplate, addVitePlugin, defineNuxtModule, directoryToURL } from '@nuxt/kit'
import { headDiagnostics, useServerBuild } from '@nuxt/kit/internal'
import type { NuxtApp, NuxtOptions } from '@nuxt/schema'
import type { SerializableHead } from '@unhead/vue/types'
import type { Unimport } from 'unimport'
import { resolveModulePath } from 'exsolve'

import { distDir } from '../dirs.ts'
import { UnheadImportsPlugin } from './plugins/unhead-imports.ts'
import { RemoveServerHeadComposablesPlugin } from './plugins/remove-server-head-composables.ts'
import { UnheadClientEagerPlugin } from './plugins/unhead-client-eager.ts'
import { AppComponentHeadPlugin, extractAppComponentHead } from './plugins/app-component-head.ts'
import type { AppComponentHeadImports } from './plugins/app-component-head.ts'

let streamingIifePromise: Promise<{ code: string, fileName: string }> | undefined
function loadStreamingIife () {
  return streamingIifePromise ??= import('unhead/stream/iife').then(({ streamingIifeCode }) => ({
    code: streamingIifeCode,
    fileName: `streaming-iife.${createHash('sha256').update(streamingIifeCode).digest('hex').slice(0, 8)}.js`,
  }))
}

const components = ['NoScript', 'Link', 'Base', 'Title', 'Meta', 'Style', 'Head', 'Html', 'Body']

export default defineNuxtModule<NuxtOptions['unhead']>({
  meta: {
    name: 'nuxt:meta',
    configKey: 'unhead',
  },
  setup (options, nuxt) {
    const runtimeDir = resolve(distDir, 'head/runtime')
    const ssrStreamingEnabled = typeof nuxt.options.experimental.ssrStreaming === 'object' && nuxt.options.experimental.ssrStreaming.enabled

    /* eslint-disable @typescript-eslint/no-deprecated */
    const legacy = options.legacy
    const headNext = nuxt.options.experimental.headNext
    /* eslint-enable @typescript-eslint/no-deprecated */

    // Transpile @unhead/vue
    nuxt.options.build.transpile.push('@unhead/vue')

    // Register components
    const componentsPath = resolve(runtimeDir, 'components')
    for (const componentName of components) {
      addComponent({
        name: componentName,
        filePath: componentsPath,
        export: componentName,
        // built-in that we do not expect the user to override
        priority: 10,
        // kebab case version of these tags is not valid
        kebabName: componentName,
      })
    }

    nuxt.options.alias['#unhead/composables'] = resolve(runtimeDir, 'composables')
    addBuildPlugin(UnheadImportsPlugin({
      rootDir: nuxt.options.rootDir,
    }))
    if (!nuxt.options.dev && !nuxt.options.test) {
      addBuildPlugin(RemoveServerHeadComposablesPlugin(), { server: false })
    }

    let unimport: Unimport | undefined
    nuxt.hook('imports:context', (context) => { unimport = context })
    const getHeadImports = async (): Promise<AppComponentHeadImports> => {
      const imports = new Map<string, string>()
      for (const [name, entry] of await unimport?.getImportMap() ?? []) {
        if (entry.from === '#app/composables/head' && !entry.type) {
          imports.set(name, entry.name)
        }
      }
      return { imports, autoImport: nuxt.options.imports.autoImport !== false }
    }

    // a custom root component may not render the app component at all, and a client-only
    // app without a server runtime may serve a document that is not rendered by Nuxt
    const defaultRootComponent = resolve(nuxt.options.appDir, 'components/nuxt-root.vue')
    const getAppComponent = (app: NuxtApp | undefined = nuxt.apps.default) => {
      if (!nuxt.options.ssr && !useServerBuild(nuxt).capabilities.server) { return }
      if (app?.mainComponent && app.rootComponent && normalize(app.rootComponent) === defaultRootComponent && existsSync(app.mainComponent)) {
        return normalize(app.mainComponent)
      }
    }
    // the head input the last generated head config holds, which the calls removed from the app
    // component are replaced with
    let hoisted: { component: string, entries: SerializableHead[] } | undefined
    let headConfigRequest: Promise<void> | undefined
    const getAppComponentHead = async (app: NuxtApp): Promise<SerializableHead[]> => {
      const component = getAppComponent(app)
      if (!component) {
        hoisted = undefined
        return []
      }

      const previous = hoisted?.component === component ? hoisted.entries : undefined
      const extracted = await extractAppComponentHead(await readFile(component, 'utf-8'), component, await getHeadImports(), {
        checkComplete: !!previous?.length,
      })
      // a save truncates the file before writing it, so the `change` event that regenerates this
      // can arrive while the file holds only the start of the component
      if (!extracted.complete && previous) {
        return previous
      }

      hoisted = { component, entries: extracted.entries }
      return extracted.entries
    }

    addBuildPlugin(AppComponentHeadPlugin({
      dev: nuxt.options.dev,
      getAppComponent: () => getAppComponent(),
      getImports: getHeadImports,
      getHoistedInput: () => hoisted?.entries,
      onHoistedInputOutOfDate () {
        // a regeneration in flight may have read the component before this request, so a request
        // waits for it rather than being dropped
        headConfigRequest = (headConfigRequest ?? Promise.resolve())
          .then(() => nuxt.callHook('builder:generateApp', { filter: template => template.filename === 'unhead.config.mjs' }))
          .catch(() => {})
      },
    }))

    if (!nuxt.options.dev) {
      addBuildPlugin(UnheadClientEagerPlugin({
        eagerEntry: resolve(runtimeDir, 'client-head-eager'),
      }), { server: false })
    }

    // v5 users get tree-shaking via the @unhead/vue/vite plugin registered below.
    // On v4 we fall back to Nuxt's composable tree-shaker so server composables
    // still get stripped from the client bundle in production builds.
    if (nuxt.options.future.compatibilityVersion < 5 && !nuxt.options.dev) {
      nuxt.options.optimization.treeShake.composables.client['@unhead/vue'] = [
        'useServerHead', 'useServerSeoMeta', 'useServerHeadSafe',
      ]
    }
    const resolveNuxtUnhead = (id: string) => resolveModulePath(id, { from: import.meta.url })

    // Register @unhead/vue/vite plugin for v5 compat mode
    // Vite 8+ ships rolldown and lightningcss as direct deps, so minifiers
    // are always available when using the vite builder. Resolve from
    // `nuxt.options.modulesDir` so dynamic imports find vite's deps, not nuxt's.
    if (nuxt.options.future.compatibilityVersion >= 5 && options.vite !== false && nuxt.options.builder === '@nuxt/vite-builder') {
      addVitePlugin(async () => {
        const importPaths = nuxt.options.modulesDir.map(d => directoryToURL(d))
        const rolldownPath = resolveModulePath('rolldown/experimental', { try: true, from: importPaths })
        const lightningcssPath = resolveModulePath('lightningcss', { try: true, from: importPaths })
        // Convert to file:// URLs for Windows compatibility with dynamic import()
        const rolldownURL = rolldownPath ? pathToFileURL(rolldownPath).href : undefined
        const lightningcssURL = lightningcssPath ? pathToFileURL(lightningcssPath).href : undefined
        const { Unhead } = await import('@unhead/vue/vite')
        const viteOptions = options.vite || {}
        return Unhead({
          validate: !nuxt.options.test,
          minify: {
            js: rolldownURL
              ? async (code) => {
                const { minify } = await import(rolldownURL)
                return (await minify('inline.js', code)).code.trim()
              }
              : undefined,
            css: lightningcssURL
              ? async (code) => {
                const { transform } = await import(lightningcssURL)
                return new TextDecoder().decode(transform({
                  filename: 'inline.css',
                  code: new TextEncoder().encode(code),
                  minify: true,
                }).code).trim()
              }
              : undefined,
          },
          ...viteOptions,
        })
      })
    }

    const unheadLegacy = resolveNuxtUnhead('@unhead/vue/legacy')
    const unheadPlugins = resolveNuxtUnhead('@unhead/vue/plugins')

    addTemplate({
      filename: 'unhead-options.mjs',
      dependsOn: [],
      getContents () {
        const isV5 = nuxt.options.future.compatibilityVersion >= 5

        // legacy is forced false on v5 by the schema resolver (which warns there), so only v4 reaches this
        if (legacy) {
          headDiagnostics.NUXT_B6003()
        }

        if (headNext === false) {
          headDiagnostics.NUXT_B6004()
        }

        const disableCapoSorting = !isV5 && (legacy || headNext === false)

        const lines: string[] = []
        // v4 parity with v2 defaults: restore the plugin set that unhead v3 no
        // longer auto-loads (DeprecationsPlugin, PromisesPlugin, TemplateParamsPlugin,
        // AliasSortingPlugin). v5 keeps TemplateParamsPlugin because %s / %siteName
        // / %separator title interpolation is a core Nuxt SEO idiom; other plugins
        // must be registered explicitly.
        if (!isV5) {
          lines.push(`import { legacyPlugins } from ${JSON.stringify(unheadLegacy)};`)
        } else {
          lines.push(`import { TemplateParamsPlugin } from ${JSON.stringify(unheadPlugins)};`)
        }
        lines.push(`export default {`)
        lines.push(`  disableDefaults: true,`)
        if (disableCapoSorting) {
          lines.push(`  disableCapoSorting: true,`)
        }
        lines.push(`  plugins: ${isV5 ? '[TemplateParamsPlugin]' : 'legacyPlugins'},`)
        lines.push(`}`)
        return lines.join('\n')
      },
    })

    addTemplate({
      filename: 'unhead-client.mjs',
      dependsOn: [],
      getContents () {
        const client = JSON.stringify(resolveNuxtUnhead('@unhead/vue/client'))
        if (!ssrStreamingEnabled) {
          return [
            `import { createHead } from ${client};`,
            `import unheadOptions from '#build/unhead-options.mjs';`,
            `export { appComponentHead } from '#build/unhead.config.mjs';`,
            `export const createClientHead = () => createHead(unheadOptions);`,
          ].join('\n')
        }
        // `createStreamableHead` consumes the `window.__unhead__` queue populated during SSR
        // streaming and returns nothing when no queue is found (e.g. bot requests served buffered).
        return [
          `import { createHead } from ${client};`,
          `import { createStreamableHead } from ${JSON.stringify(resolveNuxtUnhead('@unhead/vue/stream/client'))};`,
          `import unheadOptions from '#build/unhead-options.mjs';`,
          `export { appComponentHead } from '#build/unhead.config.mjs';`,
          `export const createClientHead = () => createStreamableHead(unheadOptions) || createHead(unheadOptions);`,
        ].join('\n')
      },
    })

    addTemplate({
      filename: 'unhead.config.mjs',
      dependsOn: (change, { app }) => !!app.mainComponent && normalize(change.path) === normalize(app.mainComponent),
      async getContents ({ app }) {
        const iifeChunkFileName = ssrStreamingEnabled && !nuxt.options.dev && !nuxt.options._prepare
          ? (await loadStreamingIife()).fileName
          : undefined
        return [
          `export const renderSSRHeadOptions = ${JSON.stringify(options.renderSSRHeadOptions || {})}`,
          // in dev the bootstrap code is inlined into the document instead of emitted
          `export const iifeChunkFileName = ${JSON.stringify(iifeChunkFileName)}`,
          `export const appComponentHead = ${JSON.stringify(await getAppComponentHead(app))}`,
        ].join('\n')
      },
    })

    // template is only exposed in nuxt context, expose in nitro context as well
    nuxt.hooks.hook('nitro:config', (config) => {
      config.virtual!['#internal/unhead-options.mjs'] = () => nuxt.vfs['#build/unhead-options.mjs'] || ''
      config.virtual!['#internal/unhead.config.mjs'] = () => nuxt.vfs['#build/unhead.config.mjs'] || ''
    })

    // Remove deprecated server composables from auto-imports in v5
    if (nuxt.options.future.compatibilityVersion >= 5) {
      const deprecated = new Set(['useServerHead', 'useServerHeadSafe', 'useServerSeoMeta'])
      nuxt.hooks.hook('imports:sources', (sources) => {
        for (const source of sources) {
          if ('from' in source && source.from === '#app/composables/head' && 'imports' in source && Array.isArray(source.imports)) {
            source.imports = (source.imports as (string | { name: string })[]).filter(
              i => !deprecated.has(typeof i === 'string' ? i : i.name),
            )
          }
        }
      })
    }

    // Emit the unhead streaming IIFE as a raw, content-hashed JS asset in
    // production so the renderer can load it as a classic script
    // (`<script async src>` without `type="module"`). The IIFE is a
    // prebuilt, pre-minified self-invoking string; routing it through the
    // bundler's chunk graph would wrap it in ESM and break the loader.
    //
    // We deliberately do not use unheadVuePlugin's SFC transform here
    // (HeadStream injection): it causes hydration mismatches because the
    // server renders <script> and the client renders null. The renderer
    // injects head update scripts outside the Vue render tree instead.
    if (ssrStreamingEnabled) {
      addVitePlugin({
        name: 'nuxt:streaming-iife-chunk',
        applyToEnvironment: (env: any) => env.name === 'client',

        async buildStart () {
          if (nuxt.options.dev) { return }
          const { code, fileName } = await loadStreamingIife()
          const prefix = nuxt.options.app.buildAssetsDir.replace(/^\//, '')
          this.emitFile({
            type: 'asset',
            fileName: prefix + fileName,
            source: code,
          })
        },
      })

      // For webpack/rspack we emit the IIFE via `compilation.emitAsset` so
      // it ships as a classic script outside the chunk graph (no ESM
      // wrapping). Client compiler, production only - dev inlines the IIFE.
      if (!nuxt.options.dev && nuxt.options.builder !== '@nuxt/vite-builder') {
        const makeIifeAssetPlugin = async () => {
          const { code, fileName } = await loadStreamingIife()
          return {
            apply (compiler: any) {
              if (compiler.options.name !== 'client') { return }
              compiler.hooks.thisCompilation.tap('nuxt:streaming-iife-chunk', (compilation: any) => {
                const { RawSource } = compiler.webpack.sources
                const { PROCESS_ASSETS_STAGE_ADDITIONAL } = compiler.webpack.Compilation
                compilation.hooks.processAssets.tap(
                  { name: 'nuxt:streaming-iife-chunk', stage: PROCESS_ASSETS_STAGE_ADDITIONAL },
                  () => {
                    if (!compilation.getAsset(fileName)) {
                      compilation.emitAsset(fileName, new RawSource(code))
                    }
                  },
                )
              })
            },
          }
        }
        addBuildPlugin({
          webpack: makeIifeAssetPlugin,
          rspack: makeIifeAssetPlugin,
        })
      }
    }

    // Add library-specific plugins
    addPlugin({ src: resolve(runtimeDir, 'plugins/unhead.client') })
    addPlugin({ src: resolve(runtimeDir, 'plugins/unhead.server') })
    if (nuxt.options.dev) {
      addPlugin({ src: resolve(runtimeDir, 'plugins/unhead-eager.client'), _skipTypes: true })
    }
  },
})
