import { mkdir, rm, writeFile } from 'node:fs/promises'
import { dirname, join, resolve } from 'node:path'

import { defineConfig } from 'tsdown'
import { vueSfcPlugin } from 'vue-sfc-transformer/rolldown'

import { checkImportTargets, failOnInvalidAnnotation } from '../../scripts/tsdown-plugins.ts'

let distCleaned: Promise<void> | undefined
function cleanDist (outDir: string) {
  distCleaned ??= rm(outDir, { recursive: true, force: true })
  return distCleaned
}

const RUNTIME_TREES = [
  'src/app',
  'src/csp/runtime',
  'src/head/runtime',
  'src/components/runtime',
  'src/islands-v2/runtime',
  'src/pages/runtime',
  'src/compiler/runtime',
  'src/webmcp/runtime',
  'src/runtime/server',
  'src/server',
]
const RUNTIME_ENTRY_GLOBS = RUNTIME_TREES.flatMap(tree => [
  `${tree}/**/*.ts`,
  `!${tree}/**/*.d.ts`,
])

const RUNTIME_NEVER_BUNDLE = [
  /^#app(\/|$)/,
  /^#app-manifest$/,
  /^#build(\/|$)/,
  /^#internal(\/|$)/,
  /^#imports$/,
  /^#islands-v2-manifest$/,
  /^#pages(\/|$)/,
  /^#unhead(\/|$)/,
  /^nuxt(\/|$)/,
  /^nitro(\/|$)/,
  /^nitropack(\/|$)/,
  '@nuxt/schema',
  '@vue/shared',
  '@unhead/vue',
  'vue',
  'vue-router',
  'vue-bundle-renderer',
  /^vue-bundle-renderer(\/|$)/,
]

// TODO: remove in the next alpha, once nuxt-og-image stops hardcoding `appDir` + `/island-hash.js`
const ISLAND_HASH_STUB = 'export * from \'./island-hash.mjs\'\n'

export default defineConfig([
  {
    dts: { generator: 'oxc' },
    entry: 'src/index.ts',
    attw: { enabled: 'ci-only', level: 'error', ignoreRules: ['internal-resolution-error'] },
    publint: 'ci-only',
    plugins: [failOnInvalidAnnotation()],
    deps: {
      onlyBundle: [],
      neverBundle: [
        /^nuxt(\/|$)/,
        '@nuxt/schema',
        '@vue/shared',
        '@unhead/vue',
        'rolldown/experimental',
        'lightningcss',
        '@vitejs/plugin-vue',
      ],
    },
    clean: false,
    hooks: {
      'build:prepare': ({ options }) => cleanDist(options.outDir),
    },
  },
  {
    // types are declared by hand in `config.d.ts`, so that `DefineNuxtConfig` stays augmentable
    dts: false,
    entry: { config: 'src/config/index.ts' },
    plugins: [failOnInvalidAnnotation()],
    deps: {
      // the only thing this entry uses from `unhead` is `escapeHtml`, which is inlined
      alwaysBundle: [/^unhead(\/|$)/],
      onlyBundle: [/^unhead(\/|$)/],
    },
    clean: false,
    hooks: {
      'build:prepare': ({ options }) => cleanDist(options.outDir),
    },
  },
  {
    unbundle: true,
    clean: false,
    hooks: {
      'build:prepare': ({ options }) => cleanDist(options.outDir),
    },
    // No `generator: 'oxc'`: it can't infer `defineDiagnostics()`'s return type, which the
    // diagnostics catalogs rely on. tsc handles it.
    dts: { sideEffects: true },
    entry: RUNTIME_ENTRY_GLOBS,
    outDir: 'dist',
    plugins: [
      failOnInvalidAnnotation(),
      checkImportTargets(import.meta.dirname),
      {
        name: 'nuxt:island-hash-stub',
        async writeBundle (outputOptions) {
          const file = join(resolve(import.meta.dirname, outputOptions.dir ?? 'dist'), 'app/island-hash.js')
          await mkdir(dirname(file), { recursive: true })
          await writeFile(file, ISLAND_HASH_STUB, 'utf-8')
        },
      },
      vueSfcPlugin({
        srcDir: 'src',
        cwd: import.meta.dirname,
        // Subpath path mappings relative to this package so vue-tsc can resolve
        // `#app`, `nuxt/app`, etc. when emitting declarations on a cold cache.
        tsconfig: './tsconfig.build.json',
        outputExtension: '.mjs',
        // Type-augmentation side-effect import from `src/app/nuxt.ts`:
        // `./types/augments.ts` contains only `declare global` blocks and
        // would otherwise be tree-shaken out of the built JS.
        preserveSideEffectImports: [/(?:^|\/)types\/augments(?:\.[tj]s)?$/],
      }),
    ],
    deps: {
      neverBundle: true,
    },
    // `deps.neverBundle: true` only covers bare package specifiers and `node_modules`;
    // subpath imports and aliases resolved at Nuxt build time need to stay external too.
    inputOptions: {
      external: RUNTIME_NEVER_BUNDLE,
    },
  },
])
