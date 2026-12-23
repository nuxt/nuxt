// @vitest-environment happy-dom
import { afterEach, describe, expect, it, vi } from 'vitest'
import { createHead } from '@unhead/vue/client'
import { cspClientNoncePlugin } from '../src/csp/runtime/client-nonce.client.ts'

describe('cspClientNoncePlugin', () => {
  afterEach(() => {
    vi.useRealTimers()
    document.head.replaceChildren()
  })

  it('propagates the document nonce only to eligible client-created head tags', async () => {
    vi.useFakeTimers()
    const meta = document.createElement('meta')
    meta.setAttribute('property', 'csp-nonce')
    meta.setAttribute('nonce', 'DOCUMENT_NONCE')
    document.head.append(meta)

    const head = createHead({ document, plugins: [cspClientNoncePlugin()] })
    head.push({
      style: [{ id: 'late-style', innerHTML: '.late{color:red}' }],
      script: [
        { id: 'late-script', innerHTML: 'window.__late = true' },
        { id: 'explicit-script', nonce: 'EXPLICIT', innerHTML: 'window.__explicit = true' },
        { id: 'json-data', type: 'application/json', innerHTML: '{}' },
      ],
      link: [
        { id: 'late-css', rel: 'stylesheet', href: '/late.css', disabled: true },
        { id: 'late-preload', rel: 'modulepreload', href: '/late.js' },
        { id: 'canonical', rel: 'canonical', href: 'https://example.com/' },
      ],
    })
    await vi.runAllTimersAsync()

    for (const id of ['late-style', 'late-script', 'late-css', 'late-preload']) {
      expect(document.getElementById(id)?.getAttribute('nonce')).toBe('DOCUMENT_NONCE')
    }
    expect(document.getElementById('explicit-script')?.getAttribute('nonce')).toBe('EXPLICIT')
    for (const id of ['json-data', 'canonical']) {
      expect(document.getElementById(id)?.hasAttribute('nonce')).toBe(false)
    }
  })
})
