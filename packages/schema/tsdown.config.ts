import { defineConfig } from 'tsdown'
import { failOnInvalidAnnotation } from '../../scripts/tsdown-plugins.ts'

export default defineConfig({
  dts: { generator: 'oxc' },
  entry: ['src/index.ts', 'src/builder-env.ts', 'src/internal.ts'],
  exports: { devExports: true },
  attw: { enabled: 'ci-only', level: 'error' },
  publint: 'ci-only',
  plugins: [failOnInvalidAnnotation()],
  deps: {
    neverBundle: true,
  },
})
