import { beforeEach, describe, expect, it, vi } from 'vitest'

import { createIslandRenderState, getIslandRenderStateResponse } from '../../src/runtime/server/renderer/island-render-state.ts'

const config = vi.hoisted(() => ({ islandsV2Enabled: false }))

vi.mock('#internal/nuxt.config.mjs', () => ({
  get islandsV2Enabled () { return config.islandsV2Enabled },
}))

describe('island render state', () => {
  beforeEach(() => {
    config.islandsV2Enabled = false
  })

  it('has no state nor response fields without islands v2', () => {
    const state = createIslandRenderState()
    expect(state).toBeUndefined()
    expect(getIslandRenderStateResponse(state)).toEqual({ nonce: undefined, nonces: undefined, chunks: undefined })
  })

  it('creates markers of a fresh nonce with islands v2', () => {
    config.islandsV2Enabled = true
    const state = createIslandRenderState()!
    expect(state.markers.component).toBe(`i:c:${state.markers.nonce}`)
    expect(state.markers.slot).toBe(`i:s:${state.markers.nonce}`)
    expect(createIslandRenderState()!.markers.nonce).not.toBe(state.markers.nonce)
    expect(getIslandRenderStateResponse(state)).toEqual({ nonce: state.markers.nonce, nonces: undefined, chunks: undefined })
  })

  it('returns the nested nonces and chunks of the render', () => {
    config.islandsV2Enabled = true
    const state = createIslandRenderState()!
    state.nested.add('nested')
    state.chunks['/c.vue'] = '/_nuxt/c.js'
    expect(getIslandRenderStateResponse(state)).toEqual({ nonce: state.markers.nonce, nonces: ['nested'], chunks: { '/c.vue': '/_nuxt/c.js' } })
  })
})
