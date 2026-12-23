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
    '/cached-missing': { cache: { maxAge: 60 } },
    '/embed': { streaming: false, headers: { 'content-security-policy': 'frame-ancestors https://partner.example' } },
    '/spa': { ssr: false },
  },
  experimental: {
    ssrStreaming: true,
  },
  compatibilityDate: 'latest',
  csp: true,
})
