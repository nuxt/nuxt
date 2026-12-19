import type { IslandRenderState, NuxtIslandResponse, NuxtSSRContext } from '#app/types'
import { islandsV2Enabled } from '#internal/nuxt.config.mjs'
import { createMarkerNonce, createMarkerSet } from '../../../islands-v2/runtime/utils/markers'

/**
 * Create the state of an island render with markers of a fresh nonce, when islands v2 is enabled.
 * Island handlers set it as `ssrContext.islands` before rendering.
 */
export function createIslandRenderState (): IslandRenderState | undefined {
  return islandsV2Enabled ? { markers: createMarkerSet(createMarkerNonce()), nested: new Set<string>(), chunks: {} } : undefined
}

/**
 * Read the island response fields of a render state: its nonce, nested nonces and chunk paths.
 * Empty fields are `undefined`, and so are all of them without a state.
 */
export function getIslandRenderStateResponse (state: IslandRenderState | undefined): Pick<NuxtIslandResponse, 'nonce' | 'nonces' | 'chunks'> {
  return {
    nonce: state?.markers.nonce,
    nonces: state?.nested.size ? [...state.nested] : undefined,
    chunks: state && Object.keys(state.chunks).length ? state.chunks : undefined,
  }
}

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
