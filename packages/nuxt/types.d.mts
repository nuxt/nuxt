import type { DefineNuxtConfig } from 'nuxt/config'

export * from './dist/index.mjs'

declare global {
  const defineNuxtConfig: DefineNuxtConfig

  interface ImportMeta {
    url: string
    readonly env: ImportMetaEnv
  }
}
