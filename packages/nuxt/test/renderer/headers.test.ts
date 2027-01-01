import { describe, expect, it } from 'vitest'

import { mergeCacheControl, mergeHeaders } from '../../src/runtime/server/renderer/headers'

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

describe('mergeCacheControl', () => {
  it.each([
    ['private', 'no-store', 'private, no-store'],
    ['private', 'public, max-age=60', 'private, max-age=60'],
    ['private', 's-maxage=60 , Public,stale-while-revalidate=60', 'private, stale-while-revalidate=60'],
    ['private', 'private="x-user", no-cache', 'private, no-cache'],
    ['private', 'public', 'private'],
    ['private', undefined, 'private'],
    ['no-store', 'public', 'no-store'],
  ])('turns %s into the one to send a response that has %s with', (pending, own, expected) => {
    const headers = new Headers({ 'cache-control': pending })
    mergeCacheControl(headers, new Headers(own ? { 'cache-control': own } : {}))
    expect(headers.get('cache-control')).toBe(expected)
  })
})
