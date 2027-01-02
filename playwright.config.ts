import { defineConfig, devices } from '@playwright/test'
import type { ConfigOptions } from '@nuxt/test-utils/playwright'
import { isCI, isWindows } from 'std-env'
import type { MatrixOptions } from './test/e2e/test-utils'

type E2eConfigOptions = ConfigOptions & MatrixOptions

interface E2eMatrixEntry {
  builder: MatrixOptions['builder']
  isDev: boolean
  nitro?: 2
  /** Run only these suites. */
  only?: string[]
}

// dev-mode entries are interleaved to spread them across the CI shards
const e2eMatrix: E2eMatrixEntry[] = [
  { builder: 'webpack', isDev: false },
  { builder: 'vite', isDev: true, nitro: 2 },
  { builder: 'rsbuild', isDev: false },
  { builder: 'rspack', isDev: false },
  { builder: 'vite', isDev: true },
  { builder: 'vite', isDev: false },
  // the webpack dev client runs modules through `eval()`, which a strict CSP blocks
  { builder: 'webpack', isDev: true, only: ['csp'] },
]

const devOnlyTests = ['hmr', 'dev-error-*']
const builtOnlyTests = ['clear-error', 'spa-preloader-*', 'server-page-css', 'chunk-error', 'no-scripts*', 'route-chunk-hints']
const viteOnlyTests = ['server-page-css', 'no-scripts*', 'dev-error-*']
/** Suites of client runtime behaviour, which does not depend on the builder. */
const runtimeTests = ['clear-error', 'nested-suspense', 'navigation-repaint', 'nuxt-time', 'preview', 'server-path-fallback', 'spa-preloader-*', 'suspense', 'ui-templates', 'webmcp']
/**
 * The chunk error runtime module is only applied with webpack, and vue-loader compiles vapor
 * SFCs as vdom components, which the webpack project already covers.
 */
const rspackExcludedTests = ['chunk-error', 'vapor']

function testIgnoreForProject (entry: E2eMatrixEntry) {
  const isVite = entry.builder === 'vite'
  return [
    ...entry.isDev ? builtOnlyTests : devOnlyTests,
    ...isVite ? [] : viteOnlyTests,
    ...isVite ? [] : runtimeTests,
    ...entry.builder === 'rspack' || entry.builder === 'rsbuild' ? rspackExcludedTests : [],
  ].map(name => `**/${name}.test.ts`)
}

/**
 * Playwright configuration for Nuxt e2e tests
 * @see https://playwright.dev/docs/test-configuration
 */
export default defineConfig<E2eConfigOptions>({
  testDir: './test/e2e',
  testMatch: '**/*.test.ts',
  timeout: (isWindows ? 360 : 120) * 1000,
  fullyParallel: !isCI,
  forbidOnly: !!isCI,
  retries: isCI ? 2 : 0,
  workers: isCI ? 1 : undefined,
  reporter: [
    ['html'],
    ['@flakiness/playwright', { flakinessProject: 'nuxt/nuxt' }],
  ],
  projects: [
    {
      name: 'setup fixtures',
      testMatch: /global\.setup\.ts/,
      teardown: 'cleanup fixtures',
    },
    {
      name: 'cleanup fixtures',
      testMatch: /global\.teardown\.ts/,
    },
    {
      name: 'select nitropack',
      testMatch: /nitropack\.setup\.ts/,
      // fixtures are prepared once, on the default server builder
      dependencies: ['setup fixtures'],
    },
    {
      name: 'setup fixtures nitro2',
      testMatch: /global\.setup\.ts/,
      teardown: 'cleanup fixtures nitro2',
      dependencies: ['select nitropack'],
    },
    {
      name: 'cleanup fixtures nitro2',
      testMatch: /global\.teardown\.ts/,
    },
    ...e2eMatrix.map((entry) => {
      const name = `e2e-${entry.nitro ? `nitro${entry.nitro}-` : ''}${entry.builder}-${entry.isDev ? 'dev' : 'built'}`
      return {
        name,
        ...entry.only && { testMatch: entry.only.map(name => `**/${name}.test.ts`) },
        testIgnore: testIgnoreForProject(entry),
        fullyParallel: !entry.isDev && !isCI,
        use: {
          ...devices['Desktop Chrome'],
          isDev: entry.isDev,
          builder: entry.builder,
          defaults: {
            nuxt: {
              dev: entry.isDev,
              setupTimeout: (isWindows ? 360 : 120) * 1000,
              serverStartTimeout: (isWindows ? 300 : 120) * 1000,
              nuxtConfig: {
                builder: entry.builder,
                ...entry.nitro ? { server: { builder: '@nuxt/nitropack-server' } } : {},
                devtools: { enabled: false },
                experimental: {
                  appManifest: true,
                },
              },
              env: {
                TEST_BUILDER: entry.builder,
                TEST_ENV: entry.isDev ? 'dev' : 'built',
                ...entry.nitro ? { TEST_NITRO_MAJOR: String(entry.nitro) } : {},
                // dev projects share fixture directories, and each runs its own dev server
                ...entry.isDev ? { NUXT_IGNORE_LOCK: '1' } : {},
              },
            },
          },
        },
        dependencies: [entry.nitro ? 'setup fixtures nitro2' : 'setup fixtures'],
      }
    }),
  ],
})
