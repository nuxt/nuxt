export default defineNuxtConfig({
  ssr: false,
  devtools: { enabled: false },
  app: {
    head: {
      title: 'Pure Vite SPA',
      templateParams: { siteName: 'Nuxt' },
      meta: [{ name: 'description', content: 'A static SPA for %siteName' }],
      script: [
        { innerHTML: 'window.__late = true' },
        { innerHTML: 'window.__critical = true', tagPriority: 'critical' },
        { innerHTML: 'window.__bodyClose = true', tagPosition: 'bodyClose' },
      ],
    },
  },
  spaLoadingTemplate: true,
  runtimeConfig: {
    public: {
      greeting: 'hello from runtime config',
    },
  },
  sourcemap: false,
  compatibilityDate: 'latest',
  vite: {
    plugins: [{
      name: 'respond-to-every-request',
      apply: 'serve',
      configureServer: server => () => {
        server.middlewares.use((_req, res) => {
          res.statusCode = 404
          res.end()
        })
      },
    }],
  },
  // the badge is skipped when `test` is set
  test: false,
  server: {
    builder: 'vite',
  },
})
