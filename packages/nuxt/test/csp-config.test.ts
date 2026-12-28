import { afterEach, describe, expect, it, vi } from 'vitest'
import { resolveCsp } from '../src/config/resolve/csp.ts'
import { optionsDiagnostics } from '../src/config/diagnostics.ts'

describe('resolveCsp', () => {
  afterEach(() => {
    vi.restoreAllMocks()
  })

  it('is disabled unless set', () => {
    expect([undefined, null, false].map(value => resolveCsp(value))).toEqual([false, false, false])
  })

  it('applies options over the defaults', () => {
    const defaults = resolveCsp(true)
    expect(defaults).toMatchObject({ reportOnly: false, nonce: true, directives: { 'script-src': ['\'strict-dynamic\''], 'style-src': ['\'self\''] } })
    expect(resolveCsp({})).toEqual(defaults)

    const directives = { 'img-src': ['\'self\'', 'https:'], 'object-src': false, 'sandbox': true }
    expect(resolveCsp({ reportOnly: true, nonce: false, directives })).toEqual({
      reportOnly: true,
      nonce: false,
      directives: { ...defaults && defaults.directives, ...directives },
    })
  })

  it('does not share its default directives between calls', () => {
    const first = resolveCsp(true)
    const sources = first && first.directives['img-src']
    if (Array.isArray(sources)) { sources.push('https://images.example.com') }
    expect(resolveCsp(true)).toMatchObject({ directives: { 'img-src': ['\'self\'', 'data:'] } })
  })

  it('reports unknown options, and stays off with `enabled: false`', () => {
    const report = vi.spyOn(optionsDiagnostics, 'NUXT_B5041').mockImplementation(() => undefined as never)
    expect(resolveCsp({ enabled: false })).toBe(false)
    expect(resolveCsp({ enabled: true, preset: 'none', sri: undefined })).toEqual(resolveCsp(true))
    expect(report.mock.calls.map(([params]) => (params as { path: string }).path)).toEqual(['csp.enabled', 'csp.enabled', 'csp.preset'])
  })

  it('reports invalid values and keeps the defaults', () => {
    const report = vi.spyOn(optionsDiagnostics, 'NUXT_B5041').mockImplementation(() => undefined as never)
    expect(resolveCsp('strict')).toBe(false)
    expect(resolveCsp({ reportOnly: 'yes', directives: { 'img-source': ['\'self\''], 'img-src': 'https:' } })).toEqual(resolveCsp(true))
    expect(report.mock.calls.map(([params]) => (params as { path: string }).path)).toEqual(['csp', 'csp.directives.img-source', 'csp.directives.img-src', 'csp.reportOnly'])
  })
})
