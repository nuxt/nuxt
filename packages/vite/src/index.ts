import type { NuxtBuilder, NuxtBuilderMeta, ViteConfig } from 'nuxt/schema'
import type { EnvironmentOptions } from 'vite'

export const bundle: NuxtBuilder['bundle'] = async (nuxt) => {
  const { bundle } = await import('./vite.ts')
  return bundle(nuxt)
}

export const setupWatcher: NonNullable<NuxtBuilder['setupWatcher']> = async (nuxt) => {
  const { setupWatcher } = await import('./watcher.ts')
  return setupWatcher(nuxt)
}

export const meta: NuxtBuilderMeta = {
  serverEnvironment: true,
}

declare module 'nuxt/schema' {
  interface ViteOptions extends ViteConfig {
    $client?: EnvironmentOptions
    $server?: EnvironmentOptions
  }
}
