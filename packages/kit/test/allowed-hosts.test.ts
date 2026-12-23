import { describe, expect, it } from 'vitest'

import { isAllowedDevHost, resolveAllowedHosts, toDevAllowedHosts } from '../src/internal/allowed-hosts.ts'

describe('resolveAllowedHosts', () => {
  it('combines `devServer.allowedHosts` and `vite.server.allowedHosts`', () => {
    expect(resolveAllowedHosts({ devServer: { allowedHosts: ['a.test'] }, vite: { server: { allowedHosts: ['b.test', 'a.test'] } } })).toEqual(['a.test', 'b.test'])
  })

  it('allows any host when either option is `true`', () => {
    expect(resolveAllowedHosts({ devServer: { allowedHosts: ['a.test'] }, vite: { server: { allowedHosts: true } } })).toBe(true)
    expect(resolveAllowedHosts({ devServer: { allowedHosts: true } })).toBe(true)
  })

  it('includes the hosts the running dev server allows', () => {
    const options = { devServer: { allowedHosts: ['a.test'] }, vite: { server: { allowedHosts: ['.example.com'] } } }
    expect(resolveAllowedHosts(options, ['.example.com', 'tunnel.test'])).toEqual(['a.test', '.example.com', 'tunnel.test'])
    expect(resolveAllowedHosts(options, true)).toBe(true)
  })

  it('ignores entries that are not hostnames', () => {
    expect(resolveAllowedHosts({ devServer: { allowedHosts: ['', 'a.test', 1 as never] } })).toEqual(['a.test'])
  })
})

describe('toDevAllowedHosts', () => {
  it('adds the loopback hosts to the configured ones, folded', () => {
    expect([...(toDevAllowedHosts(['Dev.Example.org', '[2001:DB8::1]']) as ReadonlySet<string>)]).toEqual(['localhost', '127.0.0.1', '[::1]', '::1', 'dev.example.org', '[2001:db8::1]'])
  })

  it('allows every host when any host is allowed', () => {
    expect(toDevAllowedHosts(true)).toBe(true)
  })
})

describe('isAllowedDevHost', () => {
  const allowedHosts = toDevAllowedHosts(['Dev.Example.org', '.Example.test']) as ReadonlySet<string>

  it('matches a host and an entry in any case', () => {
    expect(isAllowedDevHost('Dev.Example.org', allowedHosts)).toBe(true)
    expect(isAllowedDevHost('dev.example.org', new Set(['Dev.Example.org']))).toBe(true)
    expect(isAllowedDevHost('other.example.org', allowedHosts)).toBe(false)
  })

  it('matches a leading-dot entry and its subdomains', () => {
    expect(isAllowedDevHost('example.test', allowedHosts)).toBe(true)
    expect(isAllowedDevHost('foo.example.test', allowedHosts)).toBe(true)
    expect(isAllowedDevHost('fooexample.test', allowedHosts)).toBe(false)
    expect(isAllowedDevHost('example.test.evil.com', allowedHosts)).toBe(false)
  })

  it('matches the loopback hosts', () => {
    expect(isAllowedDevHost('localhost', allowedHosts)).toBe(true)
    expect(isAllowedDevHost('[::1]', allowedHosts)).toBe(true)
    expect(isAllowedDevHost('::1', allowedHosts)).toBe(true)
  })

  it('does not match a malformed entry', () => {
    expect(isAllowedDevHost('evil.com', new Set(['evil.com@localhost']))).toBe(false)
    expect(isAllowedDevHost('localhost', new Set(['.localhost@evil.com']))).toBe(false)
  })
})
