import { serverBuilderConfig } from '../../matrix.ts'

export default defineNuxtConfig({
  ...serverBuilderConfig,
  devtools: { enabled: false },
  runtimeConfig: { privateValue: 'private-value' },
  compatibilityDate: 'latest',
})
