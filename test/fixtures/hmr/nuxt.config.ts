import { withMatrix } from '../../matrix.ts'
import { virtualCounterPlugin } from './vite/virtual-counter-plugin.ts'

export default withMatrix({
  extends: [process.env.TEST_HMR_SIBLING_LAYER || '../hmr-sibling-layer'],
  experimental: {
    nitroAutoImports: true,
    inlineRouteRules: true,
  },
  vite: {
    plugins: [virtualCounterPlugin()],
  },
})
