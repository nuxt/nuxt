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
    '/streaming-no-csp': { streaming: true, csp: false },
    '/static': { prerender: true },
    '/cached': { cache: { maxAge: 60 } },
    '/report-only': { streaming: false, csp: { reportOnly: true } },
    '/report-only-static': { prerender: true, csp: { reportOnly: true } },
    '/embed/**': { streaming: false, csp: { directives: { 'frame-ancestors': ['\'self\'', 'https://partner.example'], 'img-src': ['\'self\'', 'https://parent.example'] } } },
    '/embed/nested': { streaming: false, csp: { directives: { 'img-src': ['\'self\'', 'https://child.example'] } } },
    'GET /get-no-csp': { streaming: false, csp: false },
    '/no-csp': { streaming: false, csp: false },
    '/spa': { ssr: false },
  },
  experimental: {
    ssrStreaming: true,
  },
  compatibilityDate: 'latest',
  csp: true,
})
