export default defineNuxtConfig({
  $env: {
    'vite-server': {
      buildDir: '.nuxt-vite-server',
      server: { builder: 'vite' },
      nitro: { output: { dir: '.output-vite-server' } },
    },
  },
  $production: {
    vite: {
      $client: {
        build: {
          rolldownOptions: {
            output: {
              chunkFileNames: '_nuxt/[name].js',
              entryFileNames: '_nuxt/[name].js',
            },
          },
        },
      },
    },
  },
  pages: false,
  devtools: { enabled: false },
  sourcemap: false,
  compatibilityDate: 'latest',
  nitro: {
    minify: true,
  },
  // The bundle-size test runs under vitest, so `nuxt build` would otherwise
  // inherit `test: true` and skip production-only stripping (e.g. diagnostics
  // `why`/`fix` text). Force it off so we measure the real shipped bundle.
  test: false,
})
