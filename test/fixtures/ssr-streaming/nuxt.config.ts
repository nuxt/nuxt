import { withMatrix } from '../../matrix.ts'

export default withMatrix({
  css: ['~/assets/main.css'],
  routeRules: {
    '/buffered': { streaming: false },
  },
  experimental: {
    ssrStreaming: true,
    componentIslands: true,
  },
})
