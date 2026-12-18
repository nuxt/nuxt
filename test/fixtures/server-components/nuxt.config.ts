import { isNuxtPrepare, islandsV2, projectSuffix, withMatrix } from '../../matrix.ts'

export default withMatrix({
  css: ['~/global.css'],
  ...(isNuxtPrepare ? {} : { buildDir: `.nuxt-${projectSuffix}` }),
  routeRules: {
    '/redirected-server-page': { redirect: '/server-page' },
  },
  experimental: {
    componentIslands: islandsV2 ? { version: 'v2', remoteIsland: true } : { selectiveClient: 'deep', remoteIsland: true },
    runtimeBaseURL: true,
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
