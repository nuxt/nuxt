import type { NuxtBuilderMeta, ViteConfig } from 'nuxt/schema'
import type { EnvironmentOptions } from 'vite'

export { bundle } from './vite.ts'
export { setupWatcher } from './watcher.ts'

export const meta: NuxtBuilderMeta = {
  serverEnvironment: true,
}

declare module 'nuxt/schema' {
  interface ViteOptions extends ViteConfig {
    $client?: EnvironmentOptions
    $server?: EnvironmentOptions
  }
}
