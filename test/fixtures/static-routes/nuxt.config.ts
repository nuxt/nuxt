import { withMatrix } from '../../matrix.ts'

export default withMatrix({
  devtools: { enabled: false },
  experimental: {
    staticRoutes: true,
  },
  compatibilityDate: 'latest',
})
