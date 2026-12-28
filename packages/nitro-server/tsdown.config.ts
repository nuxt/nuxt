import { defineConfig } from 'tsdown'
import { failOnInvalidAnnotation } from '../../scripts/tsdown-plugins.ts'

export default defineConfig([
  {
    dts: { generator: 'oxc' },
    exports: { devExports: true },
    entry: ['src/index.ts', 'src/h3.ts', 'src/augments.ts', 'src/request-types.ts'],
    attw: { enabled: 'ci-only', level: 'error', ignoreRules: ['internal-resolution-error'] },
    publint: 'ci-only',
    plugins: [failOnInvalidAnnotation()],
    deps: {
      onlyBundle: [],
      neverBundle: ['@nuxt/schema', '#app/types'],
    },
  },
  {
    dts: false,
    outDir: 'dist/runtime/',
    entry: 'src/runtime/**/*',
    unbundle: true,
    plugins: [failOnInvalidAnnotation()],
    deps: {
      onlyBundle: [],
      neverBundle: [
        '#app/entry',
        '#internal/nuxt/paths',
        '#internal/dev-server-logs-options',
        '#internal/nuxt.config.mjs',
        '#internal/nuxt/app-config',
        '#internal/nuxt/nitro-config.mjs',
        '#internal/nuxt/error-channel',
        '#internal/nuxt/host',
        '#nuxt-compat/runtime',
      ],
    },
  },
])
