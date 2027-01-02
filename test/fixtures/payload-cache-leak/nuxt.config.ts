import { isNuxtPrepare, projectSuffix, withMatrix } from '../../matrix.ts'

export default withMatrix({
  ...(isNuxtPrepare ? {} : { buildDir: `.nuxt-${projectSuffix}` }),
  router: {
    options: { sensitive: false },
  },
  routeRules: {
    '/protected/cache-cookie': { cache: { maxAge: 60, varies: ['cookie'] } },
    '/protected/isr-appmw': { isr: 60, appMiddleware: 'require-session-app' },
    '/shared/**': { swr: 60 },
    '/shared/account/**': { cache: false },
    '/api/sessions/cached': { swr: 60 },
  },
  experimental: {
    // `server/api/me.ts` relies on auto-imported `h3` utilities; Nuxt 5 defaults this off.
    nitroAutoImports: true,
  },
})
