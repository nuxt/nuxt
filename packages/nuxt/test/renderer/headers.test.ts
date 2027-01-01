import { describe, expect, it } from 'vitest'

import { mergeHeaders, preferResponseCacheControl } from '../../src/runtime/server/renderer/headers'

describe('mergeHeaders', () => {
  it('lets a session make a response private that the renderer made public', () => {
    const merged = mergeHeaders(new Headers({ 'cache-control': 'public, max-age=3600' }), new Headers({ 'cache-control': 'private' }))
    expect(merged.get('cache-control')).toBe('private')
  })

  it('adds `vary` values and cookies, but not the same ones twice', () => {
    const base = new Headers({ 'vary': 'origin', 'set-cookie': 'a=1' })
    const overlay = new Headers({ 'vary': 'cookie', 'set-cookie': 'a=1' })
    overlay.append('set-cookie', 'b=2')
    expect(mergeHeaders(base, overlay).get('vary')).toBe('origin, cookie')
    expect(base.getSetCookie()).toEqual(['a=1', 'b=2'])
    expect(mergeHeaders(new Headers({ vary: 'cookie' }), new Headers({ vary: 'cookie' })).get('vary')).toBe('cookie')
  })
})

describe('preferResponseCacheControl', () => {
  it.each([
    ['private', 'no-store', null],
    ['private', undefined, 'private'],
    ['no-store', 'public', 'no-store'],
  ])('turns %s into the one to add to a response with %s', (pending, own, expected) => {
    const headers = new Headers({ 'cache-control': pending })
    preferResponseCacheControl(new Response(null, { headers: own ? { 'cache-control': own } : {} }), headers)
    expect(headers.get('cache-control')).toBe(expected)
  })
})
