import { useNuxt } from './context.ts'
import { toArray } from './utils.ts'

/**
 * Register files that export keyed composables created with a keyed composable factory
 * (such as `createUseFetch` or `createUseAsyncData`), so that Nuxt injects keys into their calls.
 *
 * Files in the `composables/` directory of each layer are scanned automatically.
 */
export function addKeyedComposableFactoryFiles (files: string | string[]): void {
  useNuxt().hook('compiler:keyedComposableFactoryFiles', (_files) => {
    _files.push(...toArray(files))
  })
}
