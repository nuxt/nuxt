import { withMatrix } from '../../matrix.ts'

export default withMatrix({
  css: ['~/assets/main.css'],
  routeRules: {
    '/buffered': { streaming: false },
  },
  experimental: {
    ssrStreaming: true,
    // Enables the legacy `nuxt-client` selective-client island path exercised by
    // `/islands` (the `uid;client` teleport marker).
    componentIslands: { version: 'v1', selectiveClient: true },
  },
})
