export default defineNuxtConfig({
  devtools: { enabled: false },
  app: {
    head: {
      title: 'CSP Test',
      meta: [{ name: 'description', content: 'CSP test fixture' }],
    },
  },
  routeRules: {
    '/': { streaming: false },
    '/untrusted': { streaming: false },
    '/streaming': { streaming: true },
    '/static': { prerender: true },
    '/cached': { cache: { maxAge: 60 } },
    '/report-only': { streaming: false, csp: { reportOnly: true } },
    '/report-only-static': { prerender: true, csp: { reportOnly: true } },
    '/embed': { streaming: false, csp: { directives: { 'frame-ancestors': ['\'self\'', 'https://partner.example'] } } },
    '/no-csp': { streaming: false, csp: false },
    '/spa': { ssr: false },
  },
  experimental: {
    ssrStreaming: true,
  },
  compatibilityDate: 'latest',
  csp: true,
})
