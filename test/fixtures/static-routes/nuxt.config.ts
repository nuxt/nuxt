import { nitroMajor } from '../../matrix.ts'

export default defineNuxtConfig({
  ...nitroMajor ? { _nitroMajor: nitroMajor } : {},
  devtools: { enabled: false },
  routeRules: {
    '/cached/**': { swr: 60 },
    '/varied/**': { cache: { maxAge: 60, varies: ['x-tenant'] } },
  },
  experimental: {
    staticRoutes: true,
  },
  compatibilityDate: 'latest',
})
