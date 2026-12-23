import type { IslandRenderState, NuxtIslandResponse } from '#app/types'
import { createMarkerNonce, createMarkerSet } from '../../../islands-v2/runtime/utils/markers'

/**
 * Create the state of an island render with markers of a fresh nonce.
 * Island handlers set it as `ssrContext.islands` before rendering.
 */
export function createIslandRenderState (): IslandRenderState {
  return { markers: createMarkerSet(createMarkerNonce()), nested: new Set<string>(), chunks: {} }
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
