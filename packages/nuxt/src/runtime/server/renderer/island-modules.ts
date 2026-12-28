import type { NuxtSSRContext } from '#app/types'

const ISLAND_RUNTIME_MODULE_RE = /(?:^|[\\/])islands-v2[\\/]runtime[\\/]vnode[\\/]client\.(?:[cm]?js|ts)(?:\?.*)?$/
const islandRuntimeModuleIds = new WeakMap<object, string[]>()

/**
 * Preload the client island runtime on a page that rendered island markers.
 */
export function addIslandClientRuntimeModuleIds (
  ssrContext: Pick<NuxtSSRContext, 'modules'>,
  rendererContext: { manifest?: Record<string, unknown>, precomputed?: { modules?: Record<string, unknown> } },
): void {
  const modules = rendererContext.manifest ?? rendererContext.precomputed?.modules
  if (!modules) { return }
  let ids = islandRuntimeModuleIds.get(modules)
  if (!ids) {
    ids = Object.keys(modules).filter(id => ISLAND_RUNTIME_MODULE_RE.test(id.replaceAll('\\', '/')))
    islandRuntimeModuleIds.set(modules, ids)
  }
  ssrContext.modules ||= new Set()
  for (const id of ids) {
    ssrContext.modules.add(id)
  }
}
