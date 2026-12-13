// @vitest-environment happy-dom
import { describe, expect, it, vi } from 'vitest'
import { Comment, Fragment, Static, Suspense, Teleport, render } from 'vue'
import type { Slots, VNode } from 'vue'
import { isIslandsV2 } from '@nuxt/kit/internal'

import { htmlToVNode } from '../src/islands-v2/runtime/vnode/html-to-vnode.ts'
import { createImportFn, createRemoteImportFn } from '../src/islands-v2/runtime/utils/import-fn.ts'
import { encodeMarker, isMarkerNonce, readMarkerNonces } from '../src/islands-v2/runtime/utils/markers.ts'
import { isChunkPath, readBoundedText, readChunkPaths, readRemoteHead } from '../src/islands-v2/runtime/utils/remote.ts'
import { ownSlots } from '../src/islands-v2/runtime/utils/render-slots.ts'

// The real loader imports the build-generated `#islands-v2-manifest`.
vi.mock('../src/islands-v2/runtime/loader.ts', () => ({ default: { name: 'NuxtIslandComponentLoader' } }))

const NONCE = 'abcdef0123456789abcdef01'

describe('isIslandsV2', () => {
  it('accepts the string and the object form', () => {
    expect(isIslandsV2('v2')).toBe(true)
    expect(isIslandsV2({ version: 'v2', remoteIsland: true })).toBe(true)
  })

  it.each([true, false, 'auto', { remoteIsland: true }, { selectiveClient: 'deep' }] as const)('rejects %j', (value) => {
    expect(isIslandsV2(value)).toBe(false)
  })
})

describe('isChunkPath', () => {
  it.each(['/_nuxt/abc.js', '/_nuxt/@fs/D:/repo/app/Counter.vue'])('accepts %s', (path) => {
    expect(isChunkPath(path)).toBe(true)
  })

  it.each([
    ['an absolute URL', 'https://evil.test/x.js'],
    ['a protocol-relative URL', '//evil.test/x.js'],
    ['a backslash', '/\\evil.test/x.js'],
    ['a parent segment', '/_nuxt/../../x.js'],
    ['an encoded dot', '/_nuxt/%2e%2e/x.js'],
    ['a query', '/x.js?y'],
    ['a data URL', 'data:text/javascript,alert(1)'],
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
  it('reads valid nonces, and rejects a local response without one or an absent entry', () => {
    expect(readMarkerNonces({ nonce: NONCE }, false)).toEqual({ nonce: NONCE })
    expect(readMarkerNonces({ nonce: NONCE, nonces: [NONCE] }, true)).toEqual({ nonce: NONCE, nonces: [NONCE] })
    expect(readMarkerNonces({}, false)).toBeUndefined()
    expect(readMarkerNonces({ nonce: NONCE, nonces: ['short'] }, false)).toBeUndefined()
    expect(readMarkerNonces(undefined, true)).toBeUndefined()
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
})

describe('ownSlots', () => {
  const slots = { default: () => [], _: 1 } as unknown as Slots

  it('keeps the slots for an own slot function', () => {
    expect(ownSlots(slots, 'default')).toBe(slots)
  })

  it.each(['toString', '_', 'missing'])('drops them for %s', (name) => {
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
    await expect(importFn('/other.vue')).rejects.toMatchObject({ name: 'NUXT_E4027' })
    await expect(importFn('__proto__')).rejects.toMatchObject({ name: 'NUXT_E4027' })
  })
})

describe('createImportFn', () => {
  const importFn = createImportFn({ '/components/Foo.vue': () => Promise.resolve({ default: {} }) })

  it.each([
    ['a chunk spelled differently from its key', 'components/Foo.vue'],
    ['an inherited key', 'constructor'],
  ])('refuses %s', async (_, chunk) => {
    await expect(importFn(chunk)).rejects.toMatchObject({ name: 'NUXT_E4027' })
  })
})

describe('markers in remote island HTML', () => {
  const NESTED_NONCE = '0123456789abcdef01234567'
  const remote = { source: 'https://remote.test' }
  const open = (tuple: unknown[], nonce = NONCE) => `<!--i:c:${nonce}${encodeMarker(tuple)}-->`
  const close = (nonce = NONCE) => `<!--/i:c:${nonce}-->`
  const teleport = (tuple: unknown[], nonce = NONCE) => `<!--i:t:${nonce}${encodeMarker(tuple)}-->`
  const types = (vnode: VNode | undefined) => (vnode!.children as VNode[]).map(child => child.type)

  it('keeps an enabled teleport marker as a plain comment, dropping the content it carries', () => {
    const html = `${teleport(['body', false, '<b>moved</b>'])}<!--teleport start--><!--teleport end--><p>after</p>`
    expect(types(htmlToVNode(html, { nonce: NONCE, remote }))).toEqual([Comment, Comment, Comment, Static])
    render(htmlToVNode(html, { nonce: NONCE, remote })!, document.createElement('div'))
    expect(document.body.innerHTML).not.toContain('<b>moved</b>')
  })

  it('applies the same rules to the markers of nested islands', () => {
    const html = `${teleport(['body', false, '<b>x</b>'], NESTED_NONCE)}<!--teleport start--><!--teleport end-->${open([null, '/c.vue'], NESTED_NONCE)}<i>x</i>${close(NESTED_NONCE)}`
    const vnodes = types(htmlToVNode(html, { nonce: NONCE, nonces: [NESTED_NONCE], remote }))
    expect(vnodes.some(type => type === Teleport || type === Suspense)).toBe(false)
  })

  it('hydrates only client components whose chunk the response lists', () => {
    const html = `${open([null, '/c.vue'])}<i>x</i>${close()}${open([null, '/other.vue'])}<i>y</i>${close()}${open([null, 'constructor'])}<i>z</i>${close()}`
    expect(types(htmlToVNode(html, { nonce: NONCE, remote }))).toEqual(Array.from({ length: 3 }, () => [Comment, Static, Comment]).flat())
    const withChunks = { ...remote, chunks: { '/c.vue': '/_nuxt/c.js' } }
    expect(types(htmlToVNode(html, { nonce: NONCE, remote: withChunks }))).toEqual([Comment, Suspense, Comment, ...Array.from({ length: 2 }, () => [Comment, Static, Comment]).flat()])
  })
})
