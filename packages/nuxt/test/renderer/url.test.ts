import { describe, expect, it } from 'vitest'

import { parseRequestPath, payloadRequestToRoute, relativeRequestPath, routeToPayloadURL } from '../../src/runtime/server/renderer/url.ts'

describe('payload request paths', () => {
  it.each([
    ['//x/isr/_payload.json', '//x/isr'],
    ['///x/isr/_payload.json', '///x/isr'],
    ['//x/isr/_payload.json?page=2&_b=abc', '//x/isr?page=2'],
  ])('maps %s to %s', (path, route) => {
    expect(payloadRequestToRoute(path)).toBe(route)
  })

  it('keeps a leading `//` in the parsed pathname', () => {
    expect(parseRequestPath('//x/isr?a=1').pathname).toBe('//x/isr')
  })

  it.each([
    ['/', '//evil.com/x', '/evil.com/x/_payload.json?_b=id'],
    ['/', '///evil.com/x?a=1', '/evil.com/x/_payload.json?a=1&_b=id'],
    ['/base/', '//evil.com/x', '/base/evil.com/x/_payload.json?_b=id'],
    ['/', '/foo', '/foo/_payload.json?_b=id'],
    ['/', '/', '/_payload.json?_b=id'],
    ['/', '/foo/', '/foo/_payload.json?_b=id'],
    ['/', '/foo///', '/foo/_payload.json?_b=id'],
    ['/base///', '/foo///', '/base/foo/_payload.json?_b=id'],
    ['/', '/foo//bar', '/foo//bar/_payload.json?_b=id'],
    ['/base', '/foo', '/base/foo/_payload.json?_b=id'],
    ['https://cdn.example.com/', '/foo', 'https://cdn.example.com/foo/_payload.json?_b=id'],
  ])('builds a same-origin payload url from %s + %s', (baseURL, path, expected) => {
    expect(routeToPayloadURL(baseURL, path, 'id')).toBe(expected)
  })

  it('handles long runs of slashes', () => {
    const slashes = '/'.repeat(200_000)
    expect(routeToPayloadURL('/', `/foo${slashes}x`, 'id')).toBe(`/foo${slashes}x/_payload.json?_b=id`)
    expect(routeToPayloadURL(`/base${slashes}x`, '/foo', 'id')).toBe(`/base${slashes}x/foo/_payload.json?_b=id`)
  })
})

describe('relative request paths', () => {
  it.each([
    ['/', '/assets/entry.js', './assets/entry.js'],
    ['/about', '/assets/entry.js', './assets/entry.js'],
    ['/foo/', '/assets/entry.js', '../assets/entry.js'],
    ['/foo/bar', '/assets/entry.js', '../assets/entry.js'],
    ['/foo/bar/baz', '/assets/entry.js', '../../assets/entry.js'],
    ['/assets/page', '/assets/entry.js', './entry.js'],
    ['/assets/nested/page', '/assets/entry.js', '../entry.js'],
    ['/foo//bar', '/assets/entry.js', '../../assets/entry.js'],
  ])('resolves %s + %s to %s', (from, to, expected) => {
    const relative = relativeRequestPath(from, to)
    expect(relative).toBe(expected)
    expect(new URL(relative, `http://localhost${from}`).pathname).toBe(to)
  })
})
