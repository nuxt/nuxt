// @vitest-environment happy-dom
import { describe, expect, it, vi } from 'vitest'
import { Comment, Fragment, Static } from 'vue'
import type { Slots, VNode } from 'vue'
import { isIslandsV2 } from '@nuxt/kit/internal'

import { htmlToVNode } from '../src/app/components/islands-v2/dom-to-vnode.ts'
import { createRemoteImportFn } from '../src/app/components/islands-v2/import-fn.ts'
import { encodeMarker, isChunkPath, isMarkerNonce, ownSlots, readBoundedText, readChunkPaths, readMarkerNonces, readRemoteHead } from '../src/app/components/islands-v2/shared.ts'

// The real loader imports the build-generated `#islands-v2-manifest`.
vi.mock('../src/app/components/islands-v2/loader.ts', () => ({ default: { name: 'NuxtIslandComponentLoader' } }))

const NONCE = 'abcdef0123456789abcdef01'

describe('isIslandsV2', () => {
  it('accepts the string and the object form', () => {
    expect(isIslandsV2('v2')).toBe(true)
    expect(isIslandsV2({ version: 'v2', remoteIsland: true })).toBe(true)
  })

  it.each([true, false, 'auto', 'local+remote', { remoteIsland: true }, { selectiveClient: 'deep' }] as const)('rejects %j', (value) => {
    expect(isIslandsV2(value)).toBe(false)
  })
})

describe('isChunkPath', () => {
  it.each(['/_nuxt/abc.js', '/_nuxt/components/Counter.vue', '/_nuxt/@fs/D:/repo/app/Counter.vue', '/_nuxt/a%20b.js'])('accepts %s', (path) => {
    expect(isChunkPath(path)).toBe(true)
  })

  it.each([
    ['an absolute URL', 'https://evil.test/x.js'],
    ['a protocol-relative URL', '//evil.test/x.js'],
    ['a backslash', '/\\evil.test/x.js'],
    ['a relative path', '_nuxt/x.js'],
    ['a parent segment', '/_nuxt/../../x.js'],
    ['a trailing parent segment', '/_nuxt/..'],
    ['a dot segment', '/./x.js'],
    ['an encoded dot', '/_nuxt/%2e%2e/x.js'],
    ['an encoded slash', '/_nuxt/%2F%2Fevil.test'],
    ['a query', '/x.js?y'],
    ['a fragment', '/x.js#y'],
    ['a data URL', 'data:text/javascript,alert(1)'],
    ['a non-string', 1],
  ])('rejects %s', (_, path) => {
    expect(isChunkPath(path)).toBe(false)
  })
})

describe('readChunkPaths', () => {
  it('keeps only the paths that are safe to import', () => {
    expect(readChunkPaths({ '/a.vue': '/_nuxt/a.js', '/b.vue': '//evil.test/b.js', '/c.vue': 1 })).toEqual({ '/a.vue': '/_nuxt/a.js' })
    expect(readChunkPaths('/_nuxt/a.js')).toBeUndefined()
    expect(readChunkPaths(undefined)).toBeUndefined()
  })
})

describe('readMarkerNonces', () => {
  it('reads valid nonces of a local or remote response', () => {
    expect(readMarkerNonces({ nonce: NONCE }, false)).toEqual({ nonce: NONCE })
    expect(readMarkerNonces({ nonce: NONCE, nonces: [NONCE] }, true)).toEqual({ nonce: NONCE, nonces: [NONCE] })
  })

  it('rejects a local response without a valid nonce', () => {
    expect(readMarkerNonces({}, false)).toBeUndefined()
    expect(readMarkerNonces({ nonce: NONCE, nonces: ['short'] }, false)).toBeUndefined()
  })

  it('gives a remote response without a valid nonce a fresh one, so its HTML renders statically', () => {
    const html = `<div><!--i:c:${NONCE}${encodeMarker([null, '/c.vue'])}--><i>x</i><!--/i:c:${NONCE}--></div>`
    const nonces = readMarkerNonces({ nonce: 'short' }, true)!
    expect(isMarkerNonce(nonces.nonce)).toBe(true)
    expect(nonces.nonce).not.toBe(NONCE)

    const remote = { source: 'https://remote.test' }
    expect(htmlToVNode(html, { ...nonces, remote })!.type).toBe(Static)
    const fragment = htmlToVNode(`<!--legacy-->${html}`, { ...nonces, remote })!
    expect(fragment.type).toBe(Fragment)
    expect((fragment.children as VNode[]).map(vnode => vnode.type)).toEqual([Comment, Static])
  })

  it('keeps an absent payload entry an error, remote or not', () => {
    expect(readMarkerNonces(undefined, true)).toBeUndefined()
  })
})

describe('ownSlots', () => {
  const slots = { default: () => [], _: 1 } as unknown as Slots

  it('keeps the slots for an own slot function', () => {
    expect(ownSlots(slots, 'default')).toBe(slots)
  })

  it.each(['toString', 'hasOwnProperty', '_', 'missing'])('drops them for %s', (name) => {
    expect(ownSlots(slots, name)).toEqual({})
  })
})

describe('readRemoteHead', () => {
  it('keeps styles and links that load a stylesheet or preload a style, font or image', () => {
    const head = {
      style: ['a { color: red }', { innerHTML: 'b { color: blue }', media: 'print', id: 'x' }, { textContent: 'c {}' }],
      link: [
        { rel: 'stylesheet', href: '/a.css', crossorigin: 'anonymous', key: 'host-key' },
        { rel: ' Preload ', href: '/font.woff2', as: 'font', type: 'font/woff2' },
        { rel: 'prefetch', href: '/img.png', as: 'IMAGE' },
      ],
    }
    expect(readRemoteHead(head)).toEqual({
      style: [{ textContent: 'a { color: red }' }, { innerHTML: 'b { color: blue }', media: 'print' }, { textContent: 'c {}' }],
      link: [
        { rel: 'stylesheet', href: '/a.css', crossorigin: 'anonymous' },
        { rel: ' Preload ', href: '/font.woff2', as: 'font', type: 'font/woff2' },
        { rel: 'prefetch', href: '/img.png', as: 'IMAGE' },
      ],
    })
  })

  it('drops tags and attributes that can run script or rewrite the page', () => {
    const head = {
      title: 'hostile',
      titleTemplate: '%s',
      script: [{ innerHTML: 'alert(1)' }, { src: 'https://evil.test/x.js' }],
      noscript: [{ innerHTML: '<img src=x>' }],
      meta: [{ 'http-equiv': 'refresh', 'content': '0;url=https://evil.test' }],
      base: { href: 'https://evil.test/' },
      htmlAttrs: { onload: 'alert(1)' },
      bodyAttrs: { class: 'x' },
      style: [{ onload: 'alert(1)' }, { textContent: { css: 1 } }, 1, null],
      link: [
        { rel: 'stylesheet', href: '/a.css', onload: 'alert(1)', onerror: 'alert(1)', innerHTML: 'x', referrerpolicy: 'unsafe-url' },
        { rel: 'modulepreload', href: '/x.js' },
        { rel: 'preload', href: '/x.js', as: 'script' },
        { rel: 'preload', href: '/x.js' },
        { rel: 'icon', href: '/favicon.ico' },
        { rel: 'canonical', href: 'https://evil.test' },
        { rel: 'stylesheet' },
        { rel: 'stylesheet alternate', href: '/a.css' },
        'stylesheet',
      ],
    }
    expect(readRemoteHead(head)).toEqual({ link: [{ rel: 'stylesheet', href: '/a.css' }] })
  })

  it('ignores inherited keys and invalid input', () => {
    const link = Object.create({ rel: 'stylesheet', href: '/inherited.css' })
    expect(readRemoteHead({ link: [link] })).toEqual({})
    expect(readRemoteHead(JSON.parse('{"__proto__":{"link":[]},"link":{"rel":"stylesheet","href":"/a.css"}}'))).toEqual({})
    expect(readRemoteHead(undefined)).toEqual({})
    expect(readRemoteHead('x')).toEqual({})
  })
})

describe('readBoundedText', () => {
  const streamOf = (...chunks: string[]) => new Response(new ReadableStream({
    start (controller) {
      for (const chunk of chunks) { controller.enqueue(new TextEncoder().encode(chunk)) }
      controller.close()
    },
  })).body

  it('reads a body up to the limit', async () => {
    // `é` is two bytes, so the body is 10 bytes long.
    expect(await readBoundedText(streamOf('{"a":', '"é"}'), 10)).toBe('{"a":"é"}')
    expect(await readBoundedText(streamOf('{"a":', '"é"}'), 9)).toBeUndefined()
    expect(await readBoundedText(null, 1)).toBe('')
  })

  it('stops reading once the body grows past the limit', async () => {
    const pulled: number[] = []
    let n = 0
    const body = new ReadableStream<Uint8Array>({
      pull (controller) {
        pulled.push(n++)
        controller.enqueue(new Uint8Array(4))
      },
    })
    expect(await readBoundedText(body, 10)).toBeUndefined()
    expect(pulled.length).toBeLessThan(6)
  })
})

describe('createRemoteImportFn', () => {
  it('only loads chunks listed in the response', async () => {
    const importFn = createRemoteImportFn('https://remote.test', { '/c.vue': '/_nuxt/c.js' })
    await expect(importFn('/other.vue')).rejects.toThrow('No loader registered')
    await expect(importFn('__proto__')).rejects.toThrow('No loader registered')
  })
})
