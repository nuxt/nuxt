import { isNuxtPrepare, projectSuffix, withMatrix } from '../../matrix.ts'

export default withMatrix({
  devtools: { enabled: false },
  routeRules: {
    '/**': { streaming: false },
    '/client-only': { ssr: false },
    '/streamed': { streaming: true },
  },
  features: {
    // `/diagnostic` calls `useNuxtApp()` at module scope to raise `NUXT_E1001`, which async
    // context would resolve
    asyncContext: false,
  },
  experimental: {
    ssrStreaming: true,
  },
  // the overlay is skipped when `test` is set, and this fixture renders it
  test: false,
  ...(isNuxtPrepare ? {} : { buildDir: `.nuxt-${projectSuffix}` }),
  compatibilityDate: 'latest',
  nitro: {
    output: {
      dir: `.output-${projectSuffix}`,
    },
  },
})
