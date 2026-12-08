import { describe, expect, it } from 'vitest'

import { resolveAllowedHosts } from '../src/internal/allowed-hosts.ts'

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
