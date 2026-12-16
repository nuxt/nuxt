/**
 * dev-only `types` equivalent of `./types.d.mts`
 */
import type { DefineNuxtConfig } from 'nuxt/config'

export * from './src/index.ts'

declare global {
  const defineNuxtConfig: DefineNuxtConfig

  interface ImportMeta {
    url: string
    readonly env: ImportMetaEnv
  }
}
