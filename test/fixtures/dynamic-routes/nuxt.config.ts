import { withMatrix } from '../../matrix.ts'

export default withMatrix({
  devtools: { enabled: false },
  router: {
    options: {
      resolver: 'dynamic',
    },
  },
  compatibilityDate: 'latest',
})
