export default defineNuxtConfig({
  devtools: { enabled: false },
  app: {
    head: {
      title: 'Pure Vite SSR',
    },
  },
  css: ['~/assets/global.css'],
  runtimeConfig: {
    public: {
      greeting: 'hello from runtime config',
    },
  },
  routeRules: {
    '/spa': { ssr: false },
    '/no-scripts': { noScripts: true },
    '/old/**': { redirect: { to: '/about', status: 301 } },
    '/moved': { redirect: '/about?from=rule#top' },
    '/guarded': { appMiddleware: 'guard' },
    '/themed': { appLayout: 'themed' },
    '/**': { rendererPlugin: { scope: 'every route' } },
    '/rules': { rendererPlugin: { label: 'from a route rule' } },
    '/api/greeting': { rendererPlugin: { label: 'for a server handler' } },
  },
  sourcemap: false,
  compatibilityDate: 'latest',
  server: {
    builder: 'vite',
  },
})
