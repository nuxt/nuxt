import type { IslandRenderState, NuxtIslandResponse } from '#app/types'
import { islandsV2Enabled } from '#internal/nuxt.config.mjs'
import { createMarkerNonce, createMarkerSet } from '../../../islands-v2/runtime/utils/markers'

/**
 * Create the state of an island render, with markers of a fresh nonce, when islands v2 is enabled.
 * Island handlers set it as `ssrContext.islands` before rendering.
 */
export function createIslandRenderState (): IslandRenderState | undefined {
  return islandsV2Enabled ? { markers: createMarkerSet(createMarkerNonce()), nested: new Set<string>(), chunks: {} } : undefined
}

/**
 * Read the island response fields of a render state: its nonce, the nonces of its nested islands
 * and its chunk paths. Empty fields, and all of them without a state, are `undefined`.
 */
export function getIslandRenderStateResponse (state: IslandRenderState | undefined): Pick<NuxtIslandResponse, 'nonce' | 'nonces' | 'chunks'> {
  return {
    nonce: state?.markers.nonce,
    nonces: state?.nested.size ? [...state.nested] : undefined,
    chunks: state && Object.keys(state.chunks).length ? state.chunks : undefined,
  }
}
