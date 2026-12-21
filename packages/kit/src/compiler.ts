import type { Nuxt } from '@nuxt/schema'
import { useNuxt } from './context.ts'
import { toArray } from './utils.ts'

// Kept on the Nuxt instance rather than in this module, so that registrations made through
// another copy of `@nuxt/kit` reach the compiler as well
const FACTORY_FILES_KEY = '~keyedComposableFactoryFiles'

type NuxtWithFactoryFiles = Nuxt & { [FACTORY_FILES_KEY]?: string[] }

/**
 * Register files that export keyed composables created with a keyed composable factory
 * (such as `createUseFetch` or `createUseAsyncData`), so that Nuxt injects keys into their calls.
 *
 * Files in the `composables/` directory of each layer are scanned automatically.
 */
export function addKeyedComposableFactoryFiles (files: string | string[]): void {
  getKeyedComposableFactoryFiles(useNuxt()).push(...toArray(files))
}

/**
 * The files registered with `addKeyedComposableFactoryFiles()`.
 *
 * @internal
 */
export function getKeyedComposableFactoryFiles (nuxt: Nuxt): string[] {
  return (nuxt as NuxtWithFactoryFiles)[FACTORY_FILES_KEY] ||= []
}
