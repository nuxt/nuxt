import { isNuxtPrepare, projectSuffix, withMatrix } from '../../matrix.ts'
import { routeRules } from './route-rules.ts'

export default withMatrix({
  ...(isNuxtPrepare ? {} : { buildDir: `.nuxt-${projectSuffix}` }),
  routeRules,
  experimental: {
    payloadExtraction: 'client',
  },
})
