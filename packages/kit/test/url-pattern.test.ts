import { describe, expect, it } from 'vitest'

import { routeToHrefMatches } from '../src/internal/url-pattern.ts'

function matches (pattern: string, path: string) {
  return new URLPattern({ pathname: pattern }).test({ pathname: path })
}

describe('routeToHrefMatches', () => {
  it('matches a static route with and without a trailing slash', () => {
    const pattern = routeToHrefMatches('/about')

    expect(pattern).toBe('/about{/}?')
    expect(matches(pattern, '/about')).toBe(true)
    expect(matches(pattern, '/about/')).toBe(true)
    expect(matches(pattern, '/about/staff')).toBe(false)
    expect(matches(pattern, '/aboutish')).toBe(false)
  })

  it('matches a named parameter with and without a trailing slash', () => {
    const pattern = routeToHrefMatches('/news/:slug')

    expect(pattern).toBe('/news/:slug{/}?')
    expect(matches(pattern, '/news/hello')).toBe(true)
    expect(matches(pattern, '/news/hello/')).toBe(true)
    expect(matches(pattern, '/news/hello/comments')).toBe(false)
  })

  it('matches a rest wildcard route at its own prefix', () => {
    const pattern = routeToHrefMatches('/dash/**')

    expect(pattern).toBe('/dash{/*}?')
    for (const path of ['/dash', '/dash/', '/dash/stats', '/dash/stats/']) {
      expect(matches(pattern, path), path).toBe(true)
    }
    expect(matches(pattern, '/dashboards')).toBe(false)
  })

  it('matches a route whose trailing parameter can be empty at its own prefix', () => {
    const pattern = routeToHrefMatches('/docs/:slug(.*)')

    expect(pattern).toBe('/docs/:slug(.*)?')
    for (const path of ['/docs', '/docs/', '/docs/a', '/docs/a/', '/docs/a/b']) {
      expect(matches(pattern, path), path).toBe(true)
    }
    expect(matches(pattern, '/docsx')).toBe(false)
  })

  it('requires a trailing parameter that cannot be empty', () => {
    const pattern = routeToHrefMatches('/files/:id(\\d+)')

    expect(pattern).toBe('/files/:id(\\d+){/}?')
    expect(matches(pattern, '/files/1')).toBe(true)
    expect(matches(pattern, '/files/1/')).toBe(true)
    expect(matches(pattern, '/files')).toBe(false)
  })

  it('requires a trailing parameter that can be empty but is not a catch-all', () => {
    const pattern = routeToHrefMatches('/files/:id(\\d*)')

    expect(pattern).toBe('/files/:id(\\d*){/}?')
    expect(matches(pattern, '/files/1')).toBe(true)
    expect(matches(pattern, '/files/1/')).toBe(true)
    expect(matches(pattern, '/files')).toBe(false)
  })

  it('leaves the patterns that already match alone', () => {
    expect(routeToHrefMatches('/')).toBe('/')
    expect(routeToHrefMatches('/**')).toBe('/*')
    expect(matches('/*', '/')).toBe(true)
  })

  it('does not require a second trailing slash of a route that ends in one', () => {
    const pattern = routeToHrefMatches('/about/')

    expect(pattern).toBe('/about{/}?')
    expect(matches(pattern, '/about')).toBe(true)
    expect(matches(pattern, '/about/')).toBe(true)
    expect(matches(pattern, '/about//')).toBe(false)
  })
})
