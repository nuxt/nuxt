import { resolve } from 'pathe'
import type { Nuxt } from '@nuxt/schema'

/**
 * The module in `appDir` that a builder bundles as the entry of the app, without its extension:
 * `entry.async`, which imports the app dynamically, in development and with
 * `experimental.asyncEntry`, and `entry` otherwise.
 *
 * @internal
 */
export function resolveAppEntry (nuxt: Nuxt): string {
  const isAsync = nuxt.options.dev || nuxt.options.experimental.asyncEntry
  return resolve(nuxt.options.appDir, isAsync ? 'entry.async' : 'entry')
}
