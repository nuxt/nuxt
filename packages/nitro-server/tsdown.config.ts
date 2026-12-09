import { defineConfig } from 'tsdown'
import { failOnInvalidAnnotation } from '../../scripts/tsdown-plugins.ts'

export default defineConfig({
  dts: { generator: 'oxc' },
  exports: { devExports: true },
  entry: ['src/index.ts', 'src/h3.ts', 'src/augments.ts', 'src/request-types.ts'],
  plugins: [failOnInvalidAnnotation()],
  deps: {
    onlyBundle: [],
  },
})
