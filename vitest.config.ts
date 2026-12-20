import process from 'node:process'
import { resolve } from 'pathe'
import { defineVitestProject } from '@nuxt/test-utils/config'
import { configDefaults, coverageConfigDefaults, defaultExclude, defineConfig } from 'vitest/config'
import { isCI, isWindows, provider } from 'std-env'
import { getV8Flags } from '@codspeed/core'
import codspeedPlugin from '@codspeed/vitest-plugin'
import type { NuxtConfig } from 'nuxt/schema'
import type { Plugin } from 'vite'
import { defu } from 'defu'

// vitest evaluates `define` entries for `import.meta.*` once when the worker starts, so a value
// referencing a global no longer tracks changes made by a test. Replace the flags in source instead,
// which keeps them readable at call time and lets tests toggle them with `vi.stubGlobal`.
function runtimeImportMeta (flags: Record<string, string>): Plugin {
  const pattern = new RegExp(`\\bimport\\.meta\\.(${Object.keys(flags).join('|')})\\b`, 'g')
  return {
    name: 'nuxt:test-runtime-import-meta',
    enforce: 'pre',
    transform (code) {
      if (!pattern.test(code)) { return }
      pattern.lastIndex = 0
      const transformed = code.replace(pattern, (match, flag: string, index: number) => {
        // `import.meta.*` also appears as a `define` key in build code, which must stay a literal
        const quoted = /['"`]/.test(code[index - 1] || '') && /['"`]/.test(code[index + match.length] || '')
        return quoted ? match : flags[flag]!
      })
      return { code: transformed, map: null }
    },
  }
}

const commonSettings: NuxtConfig = {
  pages: true,
  routeRules: {
    '/specific-prerendered': { prerender: true },
    '/isr/**': { isr: 60 },
    '/pre/test': { redirect: '/' },
    '/pre/spa/**': { prerender: true, ssr: false },
    '/pre/**': { prerender: true },
    // Mixed-case keys must still match case-insensitively (vue-router's default).
    '/Secret/Docs/**': { ssr: false },
    '/Legacy/Home': { redirect: '/target' },
    '/Wild/**': { redirect: '/target/**' },
    '/测试': { redirect: '/unicode-target' },
    '/unicode/**': { ssr: true },
    '/unicode/测试': { ssr: false },
    '/cafÉ': { redirect: '/accented-target' },
    [`/pre-encoded/${encodeURIComponent('测试')}`]: { redirect: '/pre-encoded-target' },
  },
  experimental: {
    appManifest: process.env.TEST_MANIFEST !== 'manifest-off',
    serverPathFallback: false,
  },
  imports: {
    polyfills: false,
  },
}

// Matrix combinations for fixture tests (matches CI matrix with exclusions)
interface FixtureMatrixEntry {
  env: 'dev' | 'built'
  builder: 'vite' | 'vite-env-api' | 'rsbuild' | 'rspack' | 'webpack'
  context: 'async' | 'default'
  manifest: 'manifest-on' | 'manifest-off'
  payload: 'json' | 'js'
  inlineErrors?: boolean
  islands?: 'v2' | 'v2-explicit' | 'v1-compat5'
  legacyComponentResolution?: boolean
  nitro?: 3
  serverBuilder?: string
}

const fixtureMatrix: FixtureMatrixEntry[] = [
  // async context and app manifest off are only asserted on in vite builds, each on its own
  { env: 'dev', builder: 'vite', context: 'default', manifest: 'manifest-on', payload: 'json' },
  { env: 'built', builder: 'vite', context: 'async', manifest: 'manifest-on', payload: 'json' },
  { env: 'built', builder: 'vite', context: 'default', manifest: 'manifest-on', payload: 'json' },
  { env: 'built', builder: 'vite', context: 'default', manifest: 'manifest-off', payload: 'json' },
  // vite with js payload (async only)
  { env: 'dev', builder: 'vite', context: 'async', manifest: 'manifest-on', payload: 'js' },
  { env: 'built', builder: 'vite', context: 'async', manifest: 'manifest-on', payload: 'js' },
  { env: 'dev', builder: 'vite-env-api', context: 'default', manifest: 'manifest-on', payload: 'json' },
  { env: 'built', builder: 'vite-env-api', context: 'default', manifest: 'manifest-on', payload: 'json' },
  { env: 'dev', builder: 'rsbuild', context: 'async', manifest: 'manifest-on', payload: 'json' },
  { env: 'built', builder: 'rsbuild', context: 'default', manifest: 'manifest-on', payload: 'json' },
  { env: 'dev', builder: 'rspack', context: 'async', manifest: 'manifest-on', payload: 'json' },
  { env: 'built', builder: 'rspack', context: 'default', manifest: 'manifest-on', payload: 'json' },
  { env: 'dev', builder: 'webpack', context: 'async', manifest: 'manifest-on', payload: 'json' },
  { env: 'built', builder: 'webpack', context: 'default', manifest: 'manifest-on', payload: 'json' },
]

// The matrix above runs with `experimental.inlineErrorRendering` at its default, which is off
// below compatibility version 5. These re-run every suite asserting on an error response with it on.
const inlineErrorMatrix: FixtureMatrixEntry[] = [
  { env: 'built', builder: 'vite-env-api', context: 'default', manifest: 'manifest-on', payload: 'json', inlineErrors: true },
  { env: 'dev', builder: 'vite', context: 'default', manifest: 'manifest-on', payload: 'json', inlineErrors: true },
  { env: 'built', builder: 'vite', context: 'default', manifest: 'manifest-on', payload: 'json', inlineErrors: true },
]

const inlineErrorInclude = ['test/basic.test.ts', 'test/server-components.test.ts', 'test/static-routes.test.ts', 'test/vite-server-dev-error.test.ts', 'test/dev-error-*.test.ts']

// The matrix above runs islands v1, the default below compatibility version 5. These re-run the
// islands suite with islands v2, turned on by `compatibilityVersion: 5` or by `{ version: 'v2' }`,
// and with v1 kept by `{ version: 'v1' }` under `compatibilityVersion: 5`.
const islandsMatrix: FixtureMatrixEntry[] = [
  { env: 'dev', builder: 'vite', context: 'default', manifest: 'manifest-on', payload: 'json', islands: 'v2' },
  { env: 'built', builder: 'vite', context: 'default', manifest: 'manifest-on', payload: 'json', islands: 'v2' },
  { env: 'built', builder: 'webpack', context: 'default', manifest: 'manifest-on', payload: 'json', islands: 'v2' },
  { env: 'built', builder: 'vite', context: 'default', manifest: 'manifest-on', payload: 'json', islands: 'v2', nitro: 3 },
  { env: 'built', builder: 'vite', context: 'default', manifest: 'manifest-on', payload: 'json', islands: 'v2-explicit' },
  { env: 'built', builder: 'vite', context: 'default', manifest: 'manifest-on', payload: 'json', islands: 'v1-compat5' },
]

// re-runs the basic fixture with `experimental.compilerComponentResolution` disabled
const legacyComponentResolutionMatrix: FixtureMatrixEntry[] = [
  { env: 'built', builder: 'vite', context: 'default', manifest: 'manifest-on', payload: 'json', legacyComponentResolution: true },
]

// re-runs the suites built with nitro on nitro v3 rather than the default nitropack v2
const nitroV3Matrix: FixtureMatrixEntry[] = [
  { env: 'dev', builder: 'vite', context: 'default', manifest: 'manifest-on', payload: 'json', nitro: 3 },
  { env: 'dev', builder: 'webpack', context: 'async', manifest: 'manifest-on', payload: 'json', nitro: 3 },
  { env: 'built', builder: 'vite', context: 'default', manifest: 'manifest-on', payload: 'json', nitro: 3 },
  { env: 'built', builder: 'webpack', context: 'default', manifest: 'manifest-on', payload: 'json', nitro: 3 },
]

// re-runs the basic fixture with the nitro v2 builder configured by name, rather than reached
// through the `@nuxt/nitro-server` alias
const nitropackServerMatrix: FixtureMatrixEntry[] = [
  { env: 'dev', builder: 'vite', context: 'default', manifest: 'manifest-on', payload: 'json', serverBuilder: '@nuxt/nitropack-server' },
]

function fixtureProjectInclude (entry: FixtureMatrixEntry) {
  if (entry.inlineErrors) { return inlineErrorInclude }
  if (entry.legacyComponentResolution) { return ['test/basic.test.ts'] }
  if (entry.islands) { return ['test/server-components.test.ts'] }
  if (entry.nitro) { return ['test/*.test.ts', '!test/vite-server-*.test.ts'] }
  return ['test/*.test.ts']
}

function fixtureProjectName (entry: FixtureMatrixEntry) {
  return `fixtures:${entry.nitro ? `nitro${entry.nitro}-` : ''}${entry.builder}-${entry.env}-${entry.context}-${entry.manifest}-${entry.payload}${entry.inlineErrors ? '-inline-errors' : ''}${entry.legacyComponentResolution ? '-legacy-component-resolution' : ''}${entry.serverBuilder ? `-${entry.serverBuilder.replace(/^@[^/]+\//, '')}` : ''}${entry.islands ? `-islands-${entry.islands}` : ''}`
}

function fixtureProjectEnv (entry: FixtureMatrixEntry) {
  return {
    TEST_ENV: entry.env,
    TEST_BUILDER: entry.builder,
    TEST_CONTEXT: entry.context,
    TEST_MANIFEST: entry.manifest,
    TEST_PAYLOAD: entry.payload,
    ...entry.inlineErrors ? { TEST_ERROR_RENDERING: 'inline-errors' } : {},
    ...entry.islands ? { TEST_ISLANDS: entry.islands } : {},
    ...entry.legacyComponentResolution ? { TEST_COMPONENT_RESOLUTION: 'legacy' } : {},
    ...entry.nitro ? { TEST_NITRO_MAJOR: String(entry.nitro) } : {},
    ...entry.serverBuilder ? { TEST_SERVER_BUILDER: entry.serverBuilder } : {},
  }
}

const fixtureExclude = [...configDefaults.exclude, 'test/e2e/**', 'e2e/**', 'nuxt/**', '**/test.ts', '**/this-should-not-load.spec.js']

// stands in for the defines and aliases a server builder applies in its own bundle
function rendererProject (name: string, include: string[], rendererConfig: string, fixtureDir = './test/fixtures/standalone-renderer') {
  const artifact = (path: string) => resolve(fixtureDir, '.nuxt-renderer', path)
  return {
    define: {
      'import.meta.dev': 'false',
      'import.meta.server': 'true',
      'import.meta.client': 'false',
      'import.meta.prerender': 'false',
    },
    resolve: {
      alias: {
        'nuxt/internal/renderer-config': resolve(rendererConfig),
        'nuxt/internal/entry': artifact('renderer/entry.mjs'),
        'nuxt/internal/manifest': artifact('renderer/manifest.mjs'),
        'nuxt/internal/precomputed': artifact('renderer/precomputed.mjs'),
        'nuxt/internal/styles': artifact('renderer/styles.mjs'),
        'nuxt/internal/entry-ids': artifact('renderer/entry-ids.mjs'),
        'nuxt/internal/entry-chunk': artifact('renderer/entry-chunk.mjs'),
        'nuxt/internal/renderer-plugins': artifact('renderer/renderer-plugins.mjs'),
        '#internal/nuxt/paths': artifact('paths.mjs'),
        '#build': artifact(''),
      },
    },
    test: {
      name,
      include,
      globalSetup: ['./test/setup-renderer-prepare.ts'],
      testTimeout: 60_000,
      benchmark: { include: [] },
    },
  }
}

const rendererProjects = [
  {
    ...rendererProject('renderer', ['test/renderer/*.test.ts', '!test/renderer/inline-errors.test.ts', '!test/renderer/stream-errors.test.ts'], './test/fixtures/standalone-renderer/.nuxt-renderer/renderer/renderer-config.mjs'),
    plugins: [runtimeImportMeta({ dev: '(globalThis.__TEST_DEV__ ?? false)', prerender: '(globalThis.__TEST_PRERENDER__ ?? false)' })],
  },
  {
    ...rendererProject('renderer-inline-errors', ['test/renderer/inline-errors.test.ts', 'test/renderer/stream-errors.test.ts'], './test/fixtures/standalone-renderer/renderer-config-inline-errors.mjs'),
    plugins: [runtimeImportMeta({ dev: '(globalThis.__TEST_DEV__ ?? false)', prerender: '(globalThis.__TEST_PRERENDER__ ?? false)' })],
  },
]

const benchmarkRendererProject = rendererProject('benchmark-renderer', [], './test/fixtures/bench-renderer/.nuxt-renderer/renderer/renderer-config.mjs', './test/fixtures/bench-renderer')

export default defineConfig({
  test: {
    // required for the flakiness.io reporter to record test locations
    includeTaskLocation: isCI,
    onConsoleLog (log) {
      if (log.includes('<Suspense> is an experimental feature')) { return false }
    },
    reporters: [
      'default',
      ...provider === 'github_actions' ? ['github-actions' as const] : [],
      ['@flakiness/vitest', { flakinessProject: 'nuxt/nuxt' }],
    ],
    coverage: {
      exclude: [...coverageConfigDefaults.exclude, 'playground', '**/test/', 'scripts'],
    },
    execArgv: isCI ? getV8Flags() : undefined,
    projects: [
      {
        plugins: isCI ? [codspeedPlugin()] : [],
        test: {
          name: 'benchmark',
          include: [],
          globalSetup: ['./test/bench/setup.ts'],
          testTimeout: 300_000,
          hookTimeout: 120_000,
          benchmark: {
            include: ['**/*.bench.ts'],
            exclude: [...defaultExclude, 'test/bench/renderer.bench.ts'],
          },
        },
      },
      {
        ...benchmarkRendererProject,
        plugins: isCI ? [codspeedPlugin()] : [],
        test: {
          ...benchmarkRendererProject.test,
          globalSetup: ['./test/bench/setup-renderer.ts'],
          testTimeout: 300_000,
          benchmark: { include: ['test/bench/renderer.bench.ts'] },
        },
      },
      ...[...fixtureMatrix, ...inlineErrorMatrix, ...legacyComponentResolutionMatrix, ...nitroV3Matrix, ...nitropackServerMatrix, ...islandsMatrix].map(entry => ({
        plugins: [runtimeImportMeta({ dev: '(globalThis.__TEST_DEV__ ?? false)' })],
        test: {
          name: fixtureProjectName(entry),
          include: fixtureProjectInclude(entry),
          exclude: [...fixtureExclude, 'test/bundle.test.ts'],
          globalSetup: ['./test/setup-prepare.ts'],
          setupFiles: ['./test/setup-env.ts'],
          testTimeout: isWindows ? 60000 : 20000,
          retry: isCI ? 2 : 0,
          benchmark: { include: [] },
          env: fixtureProjectEnv(entry),
        },
      })),
      ...rendererProjects,
      {
        test: {
          name: 'bundle',
          include: ['test/bundle.test.ts'],
          globalSetup: ['./test/setup-prepare.ts'],
          setupFiles: ['./test/setup-env.ts'],
          testTimeout: 180_000,
          retry: isCI ? 2 : 0,
          benchmark: { include: [] },
        },
      },
      {
        test: {
          name: 'type-perf',
          include: ['packages/nuxt/test/typed-fetch-budget.test.ts'],
          // runs after the other projects rather than beside them
          sequence: { groupOrder: 1 },
          testTimeout: 300_000,
          benchmark: { include: [] },
        },
      },
      {
        test: {
          name: 'no-jiti',
          include: ['test/no-jiti/*.test.ts'],
          globalSetup: ['./test/setup-prepare.ts'],
          setupFiles: ['./test/setup-env.ts'],
          testTimeout: 300_000,
          benchmark: { include: [] },
        },
      },
      {
        plugins: [runtimeImportMeta({ dev: '(globalThis.__TEST_DEV__ ?? false)', server: '(globalThis.__TEST_SERVER__ ?? false)', test: '(globalThis.__TEST_TEST__ ?? false)', prerender: '(globalThis.__TEST_PRERENDER__ ?? false)', hot: '(globalThis.__TEST_HOT__ ?? undefined)' })],
        resolve: {
          alias: Object.entries({
            '#build/nuxt.config.mjs': resolve('./test/mocks/nuxt-config'),
            '#build/router.options.mjs': resolve('./test/mocks/router-options'),
            '#build/route-rules.mjs': resolve('./test/mocks/route-rules'),
            '#build/fetch': resolve('./test/mocks/fetch'),
            '#build/unhead-client.mjs': resolve('./test/mocks/unhead-client'),
            '#app-manifest': resolve('./test/mocks/app-manifest'),
            '#build/pages': resolve('./test/mocks/pages'),
            '#build/routes': resolve('./test/mocks/routes'),
            '#internal/nuxt.config.mjs': resolve('./test/mocks/nitro-nuxt-config'),
            '#internal/nuxt/paths': resolve('./test/mocks/paths'),
            '#internal/nuxt/runtime-config-schema': resolve('./test/mocks/runtime-config-schema'),
            '#internal/nuxt/runtime-config-constants': resolve('./test/mocks/runtime-config-constants'),
            '#internal/nuxt/nitropack-config': resolve('./test/mocks/nitropack-config'),
            '#internal/nuxt/error-channel': resolve('./packages/nitropack-server/src/runtime/utils/error-channel'),
            '#nuxt-compat/host': resolve('./packages/nitro-v3-server/src/runtime/host/nuxt4'),
            '#build/app.config.mjs': resolve('./test/mocks/app-config'),
            '#islands-v2-manifest': resolve('./test/mocks/islands-v2-manifest'),
            '#build/island-slots': resolve('./packages/nuxt/src/islands-v2/runtime/utils/render-island-slots'),
            '#build/island-ssr': resolve('./packages/nuxt/src/app/composables/ssr'),
            '#app': resolve('./packages/nuxt/src/app'),
          }).map(([find, replacement]) => ({ find, replacement })),
        },
        test: {
          name: 'unit',
          benchmark: { include: [] },
          globalSetup: ['./test/setup-prepare.ts'],
          setupFiles: ['./test/setup-env.ts'],
          include: ['packages/**/*.{test,spec}.ts', 'scripts/*.test.ts'],
          testTimeout: isWindows ? 60000 : 10000,
          // Excluded plugin because it should throw an error when accidentally loaded via Nuxt
          exclude: [...fixtureExclude, 'packages/nuxt/test/typed-fetch-budget.test.ts', 'packages/nitro-v3-server/**', 'packages/nitro-compat/**'],
        },
      },
      {
        plugins: [runtimeImportMeta({ dev: '(globalThis.__TEST_DEV__ ?? false)', server: '(globalThis.__TEST_SERVER__ ?? false)', test: '(globalThis.__TEST_TEST__ ?? false)', prerender: '(globalThis.__TEST_PRERENDER__ ?? false)' })],
        resolve: {
          alias: {
            '#build/nuxt.config.mjs': resolve('./test/mocks/nuxt-config'),
            '#build/router.options.mjs': resolve('./test/mocks/router-options'),
            '#build/route-rules.mjs': resolve('./test/mocks/route-rules'),
            '#app-manifest': resolve('./test/mocks/app-manifest'),
            '#build/pages': resolve('./test/mocks/pages'),
            '#build/routes': resolve('./test/mocks/routes'),
            '#internal/nuxt.config.mjs': resolve('./test/mocks/nitro-nuxt-config'),
            '#internal/nuxt/paths': resolve('./test/mocks/paths'),
            '#internal/nuxt/error-channel': resolve('./packages/nitro-v3-server/src/runtime/utils/error-channel'),
            '#internal/nuxt/host': resolve('./packages/nitro-v3-server/src/runtime/host/nuxt4'),
            '#nuxt-compat/import-meta': resolve('./test/mocks/nitro-compat-import-meta'),
            '@nuxt/nitro-server/h3': resolve('./packages/nitro-compat/src/runtime/h3-v1.ts'),
            '#nuxt-compat/flags': resolve('./test/mocks/nitro-compat-flags'),
            '#nuxt-compat/runtime': resolve('./packages/nitro-compat/src/runtime/entry'),
            '#nuxt-compat/host': resolve('./packages/nitro-v3-server/src/runtime/host/nuxt4'),
            '#nuxt-compat/route-rules': resolve('./packages/nitro-v3-server/src/runtime/utils/route-rules'),
            '#nuxt-compat/app-config': resolve('./packages/nitro-v3-server/src/runtime/utils/app-config'),
            '#build/app.config.mjs': resolve('./test/mocks/app-config'),
            '#build/fetch': resolve('./test/mocks/fetch'),
            '#islands-v2-manifest': resolve('./test/mocks/islands-v2-manifest'),
            '#build/island-slots': resolve('./packages/nuxt/src/islands-v2/runtime/utils/render-island-slots'),
            '#build/island-ssr': resolve('./packages/nuxt/src/app/composables/ssr'),
            '#app': resolve('./packages/nuxt/src/app'),
          },
        },
        test: {
          name: 'unit-nitro-v3',
          benchmark: { include: [] },
          globalSetup: ['./test/setup-prepare.ts'],
          setupFiles: ['./test/setup-env.ts'],
          include: ['packages/nitro-v3-server/**/*.{test,spec}.ts', 'packages/nitro-compat/**/*.{test,spec}.ts'],
          testTimeout: isWindows ? 60000 : 10000,
          exclude: fixtureExclude,
        },
      },
      await defineVitestProject({
        test: {
          name: 'nuxt-universal',
          dir: './test/nuxt/universal',
          environment: 'nuxt',
          globalSetup: ['./test/setup-prepare.ts'],
          environmentOptions: {
            nuxt: {
              overrides: { pages: false },
            },
          },
        },
      }),
      await defineVitestProject({
        plugins: [runtimeImportMeta({ dev: '(globalThis.__TEST_DEV__ ?? false)' })],
        test: {
          name: 'nuxt',
          dir: './test/nuxt',
          exclude: [...defaultExclude, '**/universal/**', '**/dev/**', '**/sensitive/**'],
          environment: 'nuxt',
          globalSetup: ['./test/setup-prepare.ts'],
          setupFiles: ['./test/setup-runtime.ts'],
          environmentOptions: {
            nuxt: {
              overrides: commonSettings,
            },
          },
        },
      }),
      await defineVitestProject({
        define: {
          'import.meta.dev': 'true',
        },
        test: {
          name: 'nuxt-dev',
          dir: './test/nuxt/dev',
          environment: 'nuxt',
          globalSetup: ['./test/setup-prepare.ts'],
          setupFiles: ['./test/setup-runtime.ts'],
          environmentOptions: {
            nuxt: {
              overrides: commonSettings,
            },
          },
        },
      }),
      await defineVitestProject({
        plugins: [runtimeImportMeta({ dev: '(globalThis.__TEST_DEV__ ?? false)' })],
        test: {
          name: 'nuxt-sensitive',
          dir: './test/nuxt/sensitive',
          environment: 'nuxt',
          setupFiles: ['./test/setup-runtime.ts'],
          environmentOptions: {
            nuxt: {
              overrides: defu({
                router: { options: { sensitive: true } },
                routeRules: {
                  '/Admin/Dashboard': { redirect: '/admin-target' },
                  '/admin/dashboard': { redirect: '/lower-target' },
                },
              } satisfies NuxtConfig, commonSettings),
            },
          },
        },
      }),
    ],
  },
})
