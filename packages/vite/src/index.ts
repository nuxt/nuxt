import type { NuxtBuilder, NuxtBuilderMeta, ViteConfig } from 'nuxt/schema'
import type { EnvironmentOptions } from 'vite'

let viteModule: Promise<typeof import('./vite.ts')> | undefined

export const preload = (): Promise<unknown> => {
  return viteModule ??= import('./vite.ts')
}

export const bundle: NuxtBuilder['bundle'] = async (nuxt) => {
  const { bundle } = await (viteModule ??= import('./vite.ts'))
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
