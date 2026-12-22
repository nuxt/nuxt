import { afterEach, describe, expect, it, vi } from 'vitest'
import { resolveCsp } from '../src/config/resolve/csp.ts'

describe('resolveCsp', () => {
  afterEach(() => {
    vi.restoreAllMocks()
  })

  it('defaults to false when omitted or disabled', () => {
    expect(resolveCsp(undefined)).toBe(false)
    expect(resolveCsp(null)).toBe(false)
    expect(resolveCsp(false)).toBe(false)
    expect(resolveCsp({ enabled: false })).toBe(false)
  })

  it('resolves boolean true and preset shorthands', () => {
    expect(resolveCsp(true)).toEqual({
      enabled: true,
      preset: 'strict',
      reportOnly: false,
      directives: {},
      nonce: {},
      sri: { algorithm: 'sha384' },
      hashAlgorithm: 'sha256',
      ssgMeta: true,
    })

    expect(resolveCsp('strict')).toMatchObject({ enabled: true, preset: 'strict' })
    expect(resolveCsp('none')).toMatchObject({ enabled: true, preset: 'none' })
  })

  it('resolves options object with defaults and overrides', () => {
    const resolved = resolveCsp({
      reportOnly: true,
      nonce: { directives: ['script-src', 'script-src'] },
      sri: { algorithm: 'sha512' },
      hashAlgorithm: 'sha384',
      ssgMeta: false,
      directives: {
        'img-src': ['\'self\'', 'https:'],
        'frame-ancestors': false,
        'object-src': undefined,
        'sandbox': ['allow-scripts', 'allow-same-origin'],
        'upgrade-insecure-requests': false,
        'report-to': 'csp-endpoint',
        'report-uri': ['/csp-report'],
      },
    })

    expect(resolved).toEqual({
      enabled: true,
      preset: 'strict',
      reportOnly: true,
      nonce: { directives: ['script-src'] },
      sri: { algorithm: 'sha512' },
      hashAlgorithm: 'sha384',
      ssgMeta: false,
      directives: {
        'img-src': ['\'self\'', 'https:'],
        'frame-ancestors': false,
        'sandbox': ['allow-scripts', 'allow-same-origin'],
        'upgrade-insecure-requests': false,
        'report-to': 'csp-endpoint',
        'report-uri': ['/csp-report'],
      },
    })
  })

  it('handles sandbox booleans and empty arrays', () => {
    expect(resolveCsp({ directives: { sandbox: true } })).toMatchObject({
      directives: { sandbox: true },
    })
    expect(resolveCsp({ directives: { sandbox: [] } })).toMatchObject({
      directives: { sandbox: [] },
    })
    expect(resolveCsp({ directives: { sandbox: false } })).toMatchObject({
      directives: { sandbox: false },
    })
  })

  it('strips tokens containing CSP header injection characters and warns', () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    const resolved = resolveCsp({
      directives: {
        'img-src': ['\'self\'', 'https://a.test; script-src *', 'https://b.test\r\nX-Injected: 1', 'https://c.test, script-src *', 'https://d.test https://e.test', 'https://报告.test', 'https://ok.test'],
        'report-to': 'bad;token',
      },
    })

    expect(resolved).toMatchObject({
      directives: {
        'img-src': ['\'self\'', 'https://ok.test'],
      },
    })
    expect(warn).toHaveBeenCalled()
  })

  it('warns on unknown directives and invalid option values', () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    const resolved = resolveCsp({
      preset: 'invalid' as any,
      hashAlgorithm: 'md5' as any,
      nonce: { directives: ['img-src' as any, 'script-src'] },
      sri: { algorithm: 'md5' as any },
      directives: {
        'not-a-directive': ['\'self\''],
      } as any,
    })

    expect(resolved).toMatchObject({
      preset: 'strict',
      hashAlgorithm: 'sha256',
      nonce: { directives: ['script-src'] },
      sri: { algorithm: 'sha384' },
      directives: {},
    })
    expect(warn).toHaveBeenCalled()
  })

  it('validates reporting endpoints and rejects unsafe names or URLs', () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    const resolved = resolveCsp({
      reporting: {
        'csp-endpoint': 'https://reports.example.com/csp',
        'CspEndpoint': 'https://reports.example.com/upper',
        'bad:key': 'https://reports.example.com/colon',
        'bad-url': 'https://reports.example.com/"injected',
        'backslash': 'https://reports.example.com/a\\b',
        'non-ascii': 'https://reports.example/报告',
        'padded': '  https://reports.example.com/padded  ',
      },
    })

    expect(resolved).not.toBe(false)
    if (!resolved) { throw new Error('expected resolved CSP') }
    expect(resolved.reporting).toEqual({
      'csp-endpoint': 'https://reports.example.com/csp',
      'padded': 'https://reports.example.com/padded',
    })
    expect(warn).toHaveBeenCalledTimes(5)
  })
})
