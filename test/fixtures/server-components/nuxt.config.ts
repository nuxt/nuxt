import { isNuxtPrepare, islandsMode, projectSuffix, withMatrix } from '../../matrix.ts'

export default withMatrix({
  css: ['~/global.css'],
  ...(isNuxtPrepare ? {} : { buildDir: `.nuxt-${projectSuffix}` }),
  routeRules: {
    '/redirected-server-page': { redirect: '/server-page' },
    '/gated-reports/**': { appMiddleware: 'island-auth' },
  },
  experimental: {
    componentIslands: islandsMode === 'v2'
      ? { remoteIsland: true }
      : islandsMode === 'v2-explicit'
        ? { version: 'v2', remoteIsland: true }
        : islandsMode === 'v1-compat5'
          ? { version: 'v1', selectiveClient: 'deep' }
          : { selectiveClient: 'deep' },
  },
  ...(islandsMode === 'v2' || islandsMode === 'v1-compat5') && {
    future: { compatibilityVersion: 5 },
  },
  nitro: {
    prerender: {
      routes: [
        '/prerender/island-a',
        '/prerender/island-b',
      ],
    },
  },
})
