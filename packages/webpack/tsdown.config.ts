import { defineConfig } from 'tsdown'
import { checkImportTargets, failOnInvalidAnnotation } from '../../scripts/tsdown-plugins.ts'

export default defineConfig({
  dts: { generator: 'oxc' },
  entry: ['src/index.ts', 'src/loaders/vue-module-identifier.ts'],
  attw: { enabled: 'ci-only', level: 'error' },
  publint: 'ci-only',
  plugins: [failOnInvalidAnnotation(), checkImportTargets(import.meta.dirname)],
  deps: {
    onlyBundle: [],
    neverBundle: true,
  },
})
