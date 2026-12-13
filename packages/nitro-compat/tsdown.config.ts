import { defineConfig } from 'tsdown'
import { failOnInvalidAnnotation } from '../../scripts/tsdown-plugins.ts'

export default defineConfig([
  {
    dts: { generator: 'oxc' },
    exports: { devExports: true },
    entry: ['src/index.ts'],
    attw: { enabled: 'ci-only', level: 'error' },
    publint: 'ci-only',
    plugins: [failOnInvalidAnnotation()],
    deps: {
      onlyBundle: [],
      neverBundle: ['@nuxt/schema'],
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
        '#nuxt-compat/app-config',
        '#nuxt-compat/flags',
        '#nuxt-compat/host',
        '#nuxt-compat/import-meta',
        '#nuxt-compat/route-rules',
        '#internal/nuxt/paths',
      ],
    },
  },
  {
    // declarations for the files server auto-imports and the server tsconfig name by path,
    // named so that an extensionless path resolves them
    dts: { dtsOnly: true },
    outDir: 'dist/runtime/',
    entry: [
      'src/runtime/cache.ts',
      'src/runtime/event.ts',
      'src/runtime/h3-v1.ts',
      'src/runtime/nitro-v2-types.ts',
      'src/runtime/render.ts',
      'src/runtime/runtime-config.ts',
    ],
    unbundle: true,
    outExtensions: () => ({ js: '.js' }),
    deps: {
      onlyBundle: [],
      neverBundle: [/^nitro(?:\/|$)/],
    },
  },
])
