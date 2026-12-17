import type { Nuxt, NuxtOptions } from 'nuxt/schema'

type Awaitable<T> = T | Promise<T>

/** The parts of creating a Nuxt instance that depend on the UI framework of the app. */
export interface NuxtFramework {
  /** Called with the loaded options, before the internal modules are added and Nuxt is created. */
  extendOptions: (options: NuxtOptions) => Awaitable<void>
  /** Called before the core build plugins are registered and modules are installed. */
  setup: (nuxt: Nuxt) => Awaitable<void>
  /** Called once modules are installed and the built-in components and app plugins are registered. */
  afterModules: (nuxt: Nuxt) => Awaitable<void>
}
