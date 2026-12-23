import type { NuxtOptions } from '@nuxt/schema'

type IslandsOptions = {
  experimental: Pick<NuxtOptions['experimental'], 'componentIslands'>
  future: Pick<NuxtOptions['future'], 'compatibilityVersion'>
}

/**
 * Whether `experimental.componentIslands` selects islands v2.
 * An explicit `'v1'` / `'v2'` (or `{ version }`) wins. Otherwise islands v2 is the default with `future.compatibilityVersion: 5`.
 */
export function isIslandsV2 (options: IslandsOptions): boolean {
  const componentIslands = options.experimental.componentIslands
  if (!componentIslands) {
    return false
  }
  const version = typeof componentIslands === 'object' ? componentIslands.version : componentIslands
  if (version === 'v1' || version === 'v2') {
    return version === 'v2'
  }
  return options.future.compatibilityVersion >= 5
}
