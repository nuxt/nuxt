// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createHead } from '@unhead/vue/client'
import { cspHeadPlugin } from '../src/csp/runtime/head.client.ts'

describe('cspHeadPlugin', () => {
  beforeEach(() => {
    vi.useFakeTimers()
  })

  afterEach(() => {
    vi.useRealTimers()
    document.head.replaceChildren()
    document.adoptedStyleSheets = []
  })

  it('sets the nonce of the page on tags that need it', async () => {
    document.head.innerHTML = '<meta property="csp-nonce" nonce="PAGE">'
    createHead({ document, plugins: [cspHeadPlugin(true)] }).push({
      style: [{ id: 'style', innerHTML: '.late{color:red}' }],
      script: [
        { id: 'script', innerHTML: 'window.__late = true' },
        { id: 'own-nonce', nonce: 'OWN', innerHTML: 'window.__own = true' },
        { id: 'json', type: 'application/json', innerHTML: '{}' },
      ],
      link: [
        { id: 'preload', rel: 'modulepreload', href: '/late.js' },
        { id: 'canonical', rel: 'canonical', href: 'https://example.com/' },
      ],
    })
    await vi.runAllTimersAsync()

    const nonces = Object.fromEntries(Array.from(document.head.querySelectorAll('[id]'), el => [el.id, el.getAttribute('nonce')]))
    expect(nonces).toEqual({ 'style': 'PAGE', 'script': 'PAGE', 'own-nonce': 'OWN', 'json': null, 'preload': 'PAGE', 'canonical': null })
  })

  it('keeps the order of the styles in the head when an earlier one changes', async () => {
    document.head.innerHTML = '<style>.a{color:red}</style><style>.a{color:blue}</style>'
    const head = createHead({ document, plugins: [cspHeadPlugin(true)] })
    const first = head.push({ style: ['.a{color:red}'] })
    head.push({ style: ['.a{color:blue}'] })
    await vi.runAllTimersAsync()
    expect(document.adoptedStyleSheets).toEqual([])

    first.patch({ style: ['.a{color:green}'] })
    await vi.runAllTimersAsync()
    expect(document.adoptedStyleSheets.map(sheet => sheet.cssRules[0]!.cssText)).toEqual([expect.stringContaining('green'), expect.stringContaining('blue')])
  })

  it('applies a repeated style each time it is used', async () => {
    const head = createHead({ document, plugins: [cspHeadPlugin(true)] })
    for (const [key, css] of [['1', '.a{color:red}'], ['2', '.a{color:blue}'], ['3', '.a{color:red}']]) {
      head.push({ style: [{ key, innerHTML: css }] })
    }
    await vi.runAllTimersAsync()
    expect(document.adoptedStyleSheets.map(sheet => sheet.cssRules[0]!.cssText)).toEqual([expect.stringContaining('red'), expect.stringContaining('blue'), expect.stringContaining('red')])
  })

  it('leaves styles to a policy that does not list hashes', async () => {
    createHead({ document, plugins: [cspHeadPlugin(false)] }).push({ style: ['@import url("/theme.css");'] })
    await vi.runAllTimersAsync()
    expect(document.querySelector('style')?.textContent).toBe('@import url("/theme.css");')
    expect(document.adoptedStyleSheets).toEqual([])
  })

  it('adopts the styles that the HTML of a page without a nonce does not have', async () => {
    document.head.innerHTML = '<style>.initial{color:red}</style>'
    const other = new CSSStyleSheet()
    document.adoptedStyleSheets = [other]

    const head = createHead({ document, plugins: [cspHeadPlugin(true)] })
    head.push({ style: ['.initial{color:red}'] })
    const late = head.push({ style: [{ innerHTML: '.late{color:blue}', media: 'print' }] })
    await vi.runAllTimersAsync()

    expect(Array.from(document.querySelectorAll('style'), style => style.textContent)).toEqual(['.initial{color:red}'])
    expect(document.adoptedStyleSheets).toHaveLength(2)
    const [, sheet] = document.adoptedStyleSheets
    expect(sheet!.cssRules[0]!.cssText).toContain('.late')

    head.push({ title: 'unrelated' })
    await vi.runAllTimersAsync()
    expect(document.adoptedStyleSheets[1]).toBe(sheet)

    late.dispose()
    await vi.runAllTimersAsync()
    expect(document.adoptedStyleSheets).toEqual([other])
  })
})
