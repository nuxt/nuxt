import type { NuxtOptions } from '@nuxt/schema'

/**
 * Whether `experimental.componentIslands` selects islands v2.
 * Defaults to v2 in Nuxt 5 unless disabled (`false`) or explicitly set to `'v1'` / `{ version: 'v1' }`.
 */
export function isIslandsV2 (componentIslands: NuxtOptions['experimental']['componentIslands']): boolean {
  if (!componentIslands) {
    return false
  }
  if (componentIslands === 'v1' || (typeof componentIslands === 'object' && componentIslands.version === 'v1')) {
    return false
  }
  return true
}
