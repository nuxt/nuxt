import { describe, expect, it } from 'vitest'

import { createIslandRenderState, getIslandRenderStateResponse } from '../../src/runtime/server/renderer/island-render-state.ts'

describe('island render state', () => {
  it('has no response fields without a state', () => {
    expect(getIslandRenderStateResponse(undefined)).toEqual({ nonce: undefined, nonces: undefined, chunks: undefined })
  })

  it('creates markers of a fresh nonce', () => {
    const state = createIslandRenderState()
    expect(state.markers.component).toBe(`i:c:${state.markers.nonce}`)
    expect(state.markers.slot).toBe(`i:s:${state.markers.nonce}`)
    expect(createIslandRenderState().markers.nonce).not.toBe(state.markers.nonce)
    expect(getIslandRenderStateResponse(state)).toEqual({ nonce: state.markers.nonce, nonces: undefined, chunks: undefined })
  })

  it('returns the nested nonces and chunks of the render', () => {
    const state = createIslandRenderState()
    state.nested.add('nested')
    state.chunks['/c.vue'] = '/_nuxt/c.js'
    expect(getIslandRenderStateResponse(state)).toEqual({ nonce: state.markers.nonce, nonces: ['nested'], chunks: { '/c.vue': '/_nuxt/c.js' } })
  })
})
