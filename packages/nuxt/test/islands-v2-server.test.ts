// @vitest-environment node
import { describe, expect, it, vi } from 'vitest'
import { Teleport, createSSRApp, defineComponent, h } from 'vue'
import type { Component, ComponentInternalInstance } from 'vue'
import { renderToString, ssrRenderComponent, ssrRenderSlot } from 'vue/server-renderer'

import type { IslandRenderState } from '../src/app/types.ts'
import type { SSRBuffer } from '../src/app/components/ssr-buffer.ts'
import { pickDeclaredIslandProps } from '../src/app/island-props.ts'
import { unroll } from '../src/islands-v2/runtime/ssr/buffer.ts'
import { ssrRenderSlot as islandSsrRenderSlot } from '../src/islands-v2/runtime/ssr/slot.ts'
import { ssrRenderClientComponent } from '../src/islands-v2/runtime/ssr/client-component.ts'
import { renderIslandSlots } from '../src/islands-v2/runtime/utils/render-slots.ts'
import {
  FRAGMENT_END,
  FRAGMENT_START,
  TELEPORT_END,
  TELEPORT_START,
  createMarkerNonce,
  createMarkerSet,
  encodeMarker,
  isComponentMarker,
  isMarkerNonce,
} from '../src/islands-v2/runtime/utils/markers.ts'

// The real loader imports the build-generated `#islands-v2-manifest`.
vi.mock('../src/islands-v2/runtime/loader.ts', () => ({ default: { name: 'NuxtIslandComponentLoader' } }))
vi.mock('#islands-v2-manifest', () => ({ chunkPaths: { '/components/Child.vue': '/_nuxt/child.js' } }))

type Push = (item: unknown) => void
// The push the islands compiler hands a slot fallback.
type HtmlPush = (html: string) => void

const BACKSLASH = String.fromCharCode(92)

const CHUNK = '/components/Child.vue'

const Child = defineComponent({
  name: 'Child',
  props: ['msg'],
  ssrRender (ctx: any, push: Push, parent: ComponentInternalInstance) {
    push(`<span>${ctx.msg}</span>`)
    ssrRenderSlot(ctx.$slots, 'default', {}, null, push as any, parent)
  },
})

function createParent (props: Record<string, unknown>, enabled?: boolean, chunk: string | null = CHUNK, mount?: boolean) {
  return defineComponent({
    ssrRender (_ctx: unknown, push: Push, parent: ComponentInternalInstance) {
      push('<div>')
      // `_: 1` marks the slots as compiled, as the SSR compiler emits them.
      push(ssrRenderClientComponent(Child, props, {
        default: (_props: unknown, slotPush?: Push) => { slotPush?.('<b>slot</b>') },
        _: 1,
      } as any, parent, { enabled, chunk: chunk ?? undefined, mount }))
      push('</div>')
    },
  })
}

function readMarker (html: string, nonce: string): unknown {
  const match = html.match(new RegExp(`<!--i:c:${nonce}(.*?)-->`))
  return match ? JSON.parse(match[1]!) : undefined
}

describe('encodeMarker', () => {
  const values = ['-->', '--!>', '<!--', '</script>', `${BACKSLASH}--${BACKSLASH}<`]

  it.each(values)('cannot close or open a comment with %j', (value) => {
    const tuple = [{ value }, 'chunk', 'default', { default: value }]
    const encoded = encodeMarker(tuple)
    expect(encoded).not.toContain('--')
    expect(encoded).not.toContain('<')
    expect(JSON.parse(encoded)).toEqual(tuple)
  })
})

describe('isComponentMarker', () => {
  it.each([
    [[null, '/c.vue', 'default', {}, 1], true],
    [[null, '/c.vue', 'default', {}, true], false],
    [[null, '/c.vue', 'default', {}, '1'], false],
  ])('validates the mount flag of %j', (tuple, valid) => {
    expect(isComponentMarker(tuple)).toBe(valid)
  })

  it.each(['_', '_ctx', '$stable', 'constructor', '__proto__'])('rejects a slot named %j', (name) => {
    const tuple = JSON.parse(`[null,"/c.vue","default",{"default":"","${name}":""}]`)
    expect(isComponentMarker(tuple)).toBe(false)
  })

  it('accepts slots named like other prototype keys', () => {
    expect(isComponentMarker([null, '/c.vue', 'default', { default: '', toString: '' }])).toBe(true)
  })
})

describe('pickDeclaredIslandProps', () => {
  const Declared = defineComponent({
    props: { msg: String },
    setup: props => () => h('div', { class: 'root' }, props.msg),
  })

  it('keeps undeclared request props off the island root', async () => {
    const props = { msg: 'hi', id: 'evil', onclick: 'alert(1)', innerHTML: '<img src=x onerror=alert(1)>', key: 'k', ref: 'r' }
    const picked = pickDeclaredIslandProps(props, Declared)
    expect(picked).toEqual({ msg: 'hi' })
    expect(await renderToString(createSSRApp(() => h(Declared, picked)))).toBe('<div class="root">hi</div>')
  })

  it('ignores inherited keys', () => {
    expect(pickDeclaredIslandProps({ constructor: 'x', toString: 'y' }, Declared)).toEqual({})
  })
})

describe('unroll', () => {
  it('never copies the rest of an async buffer per item', async () => {
    const buffer: SSRBuffer = []
    for (let i = 0; i < 3000; i++) { buffer.push(Promise.resolve([`<p${i}>`]), `<s${i}>`) }
    let copied = 0
    const count = (method: 'slice' | 'concat') => {
      const original = Array.prototype[method] as (...args: unknown[]) => unknown[]
      return vi.spyOn(Array.prototype, method).mockImplementation(function (this: unknown[], ...args: unknown[]) {
        const result = original.apply(this, args)
        copied += result.length
        return result
      })
    }
    const spies = [count('slice'), count('concat')]
    try {
      await unroll(buffer)
    } finally {
      for (const spy of spies) { spy.mockRestore() }
    }
    // A copy per awaited item would copy about `length² / 4` items.
    expect(copied).toBeLessThan(buffer.length)
  })
})

function islandContext (): { islands: IslandRenderState } {
  return { islands: { markers: createMarkerSet(createMarkerNonce()), nested: new Set(), chunks: {} } }
}

describe('createMarkerNonce', () => {
  it('creates a distinct valid nonce per call', () => {
    const nonce = createMarkerNonce()
    expect(isMarkerNonce(nonce)).toBe(true)
    expect(createMarkerNonce()).not.toBe(nonce)
  })
})

describe('Vue anchor comments', () => {
  it('match the anchors Vue renders around fragments and teleports', async () => {
    const html = await renderToString(createSSRApp({
      render: () => [
        h(Teleport, { to: 'body' }, [h('i')]),
        h(Teleport, { to: 'body', disabled: true }, [h('b')]),
      ],
    }), {})
    const [start, end] = [`<!--${TELEPORT_START}-->`, `<!--${TELEPORT_END}-->`]
    expect(html).toBe(`<!--${FRAGMENT_START}-->${start}${end}${start}<b></b>${end}<!--${FRAGMENT_END}-->`)
  })
})

describe('ssrRenderClientComponent', () => {
  const props = {
    msg: 'hi',
    onClick: () => {},
    onUpdateValue: () => {},
    key: 'k',
    ref: 'r',
    ref_for: true,
    ref_key: 'r',
  }

  it('wraps the component in markers bound to the render nonce', async () => {
    const context = islandContext()
    const nonce = context.islands.markers.nonce
    const html = await renderToString(createSSRApp(createParent(props)), context)

    expect(html).toContain(`<!--i:c:${nonce}[`)
    expect(html).toContain(`<span>hi</span><!--[--><b>slot</b><!--]--><!--/i:c:${nonce}--></div>`)
    expect(readMarker(html, nonce)).toEqual([{ msg: 'hi' }, CHUNK, 'default', { default: '<b>slot</b>' }])
  })

  it('flags a mounted target in the tuple and wraps its HTML in fragment anchors', async () => {
    const context = islandContext()
    const nonce = context.islands.markers.nonce
    const html = await renderToString(createSSRApp(createParent(props, undefined, CHUNK, true)), context)
    expect(html).toContain(`--><!--[--><span>hi</span><!--[--><b>slot</b><!--]--><!--]--><!--/i:c:${nonce}--></div>`)
    expect(readMarker(html, nonce)).toEqual([{ msg: 'hi' }, CHUNK, 'default', { default: '<b>slot</b>' }, 1])

    const bare = islandContext()
    const withoutSlots = defineComponent({
      ssrRender (_ctx: unknown, push: Push, parent: ComponentInternalInstance) {
        push(ssrRenderClientComponent(Child, { msg: 'x' }, null, parent, { chunk: CHUNK, mount: true }))
      },
    })
    const bareHtml = await renderToString(createSSRApp(withoutSlots), bare)
    expect(readMarker(bareHtml, bare.islands.markers.nonce)).toEqual([{ msg: 'x' }, CHUNK, 'default', {}, 1])
  })

  it('records the client path of the chunk for remote hosts', async () => {
    const context = islandContext()
    await renderToString(createSSRApp(createParent(props)), context)
    expect(context.islands.chunks).toEqual({ [CHUNK]: '/_nuxt/child.js' })

    const unlisted = islandContext()
    await renderToString(createSSRApp(createParent(props, undefined, '/components/Other.vue')), unlisted)
    expect(unlisted.islands.chunks).toEqual({})
  })

  it.each([
    ['without a scanned chunk', createParent(props, undefined, null), islandContext],
    ['without a nonce', createParent(props), () => ({})],
    ['when `enabled` is false', createParent(props, false), islandContext],
  ])('renders plain Vue output %s', async (_, parent, context) => {
    const html = await renderToString(createSSRApp(parent), context())
    expect(html).toBe('<div><span>hi</span><!--[--><b>slot</b><!--]--></div>')
  })

  it('escapes comment delimiters in props', async () => {
    const context = islandContext()
    const nonce = context.islands.markers.nonce
    const html = await renderToString(createSSRApp(createParent({ msg: '--><img>' })), context)
    const [marker] = html.match(new RegExp(`<!--i:c:${nonce}.*?-->`))!
    expect(marker.slice(4, -3)).not.toMatch(/--|</)
    expect((readMarker(html, nonce) as unknown[])[0]).toEqual({ msg: '--><img>' })
  })

  it('captures slots named like prototype keys, except reserved names', async () => {
    const names = ['default', 'toString', 'constructor']
    const Target = defineComponent({
      name: 'Target',
      ssrRender (ctx: any, push: Push, parent: ComponentInternalInstance) {
        for (const name of names) { ssrRenderSlot(ctx.$slots, name, {}, null, push as any, parent) }
      },
    })
    const context = islandContext()
    const nonce = context.islands.markers.nonce
    const Root = defineComponent({
      ssrRender (_ctx: unknown, push: Push, parent: ComponentInternalInstance) {
        const slots = Object.fromEntries(names.map(name => [name, (_: unknown, slotPush: Push) => { slotPush(`<b>${name}</b>`) }]))
        push(ssrRenderClientComponent(Target, null, { ...slots, _: 1 } as any, parent, { chunk: CHUNK }))
      },
    })
    const html = await renderToString(createSSRApp(Root), context)
    const marker = readMarker(html, nonce)

    expect(html).toContain('<b>constructor</b>')
    expect(marker).toEqual([null, CHUNK, 'default', { default: '<b>default</b>', toString: '<b>toString</b>' }])
    expect(isComponentMarker(marker)).toBe(true)
  })
})

describe('slots the server render did not call', () => {
  type SlotFn = (props: any, push: Push, parent: ComponentInternalInstance) => void

  // Renders none of its slots, as a `.server.vue` skeleton or a closed accordion does.
  const Skeleton = defineComponent({
    name: 'Skeleton',
    ssrRender (_ctx: unknown, push: Push) { push('<p>skeleton</p>') },
  })

  // Renders `slots` for a target, as the island root, so its own `<slot>`s become placeholders.
  async function render (target: object, slots: (rootSlots: any) => Record<string, SlotFn>, options: { mount?: boolean, allSlots?: boolean } = {}) {
    const context = islandContext()
    const errorHandler = vi.fn()
    const Root = defineComponent({
      ssrRender (ctx: any, push: Push, parent: ComponentInternalInstance) {
        push(ssrRenderClientComponent(target as any, null, { ...slots(ctx.$slots), _: 1 } as any, parent, { chunk: CHUNK, ...options }))
      },
    })
    const app = createSSRApp({
      render: () => {
        const vnode = h(Root)
        context.islands.root = vnode
        return vnode
      },
    })
    app.config.errorHandler = errorHandler
    const html = await renderToString(app, context)
    expect(errorHandler).not.toHaveBeenCalled()
    return { html, context, nonce: context.islands.markers.nonce, slots: (readMarker(html, context.islands.markers.nonce) as unknown[])[3] }
  }

  it('leaves out the slots the target did not render, from the marker and the whole HTML', async () => {
    const Gate = defineComponent({
      name: 'Gate',
      props: ['allowed'],
      ssrRender (ctx: any, push: Push, parent: ComponentInternalInstance) {
        if (ctx.allowed) { ssrRenderSlot(ctx.$slots, 'default', {}, null, push as any, parent) }
        ssrRenderSlot(ctx.$slots, 'shown', {}, null, push as any, parent)
      },
    })
    const context = islandContext()
    const Root = defineComponent({
      ssrRender (_ctx: unknown, push: Push, parent: ComponentInternalInstance) {
        push(ssrRenderClientComponent(Gate, { allowed: false }, {
          default: (_: unknown, slotPush: Push) => { slotPush('<b>SECRET</b>') },
          shown: (_: unknown, slotPush: Push) => { slotPush('<i>shown</i>') },
          _: 1,
        } as any, parent, { chunk: CHUNK }))
      },
    })
    const html = await renderToString(createSSRApp(Root), context)
    expect(html).not.toContain('SECRET')
    expect(readMarker(html, context.islands.markers.nonce)).toEqual([{ allowed: false }, CHUNK, 'default', { shown: '<i>shown</i>' }])

    const { html: pairHtml, slots } = await render(Skeleton, () => ({
      default: (_, push) => { push('<b>SECRET</b>') },
    }), { mount: true })
    expect(pairHtml).not.toContain('SECRET')
    expect(slots).toEqual({})
  })

  it('captures the slots of a mounted pair whose server half renders none with `.slots`, outside the page HTML', async () => {
    const { html, nonce, slots } = await render(Skeleton, () => ({
      default: (_, push) => { push('<b>d</b>') },
      named: (_, push) => { push('<i>n</i>') },
    }), { mount: true, allSlots: true })
    expect(slots).toEqual({ default: '<b>d</b>', named: '<i>n</i>' })
    expect(html.replace(/<!--i:c:.*?-->/, '')).toBe(`<!--[--><p>skeleton</p><!--]--><!--/i:c:${nonce}-->`)
  })

  it('captures a slot an ordinary target leaves closed with `.slots`, rendering each slot once', async () => {
    const calls: string[] = []
    const { html, slots } = await render(Child, () => ({
      default: (_, push) => { calls.push('default'); push('<b>d</b>') },
      closed: (_, push) => { calls.push('closed'); push('<i>c</i>') },
    }), { allSlots: true })
    expect(slots).toEqual({ default: '<b>d</b>', closed: '<i>c</i>' })
    expect(calls).toEqual(['default', 'closed'])
    expect(html.replace(/<!--i:c:.*?-->/, '')).not.toContain('<i>c</i>')
  })

  const renderFailing = (Failing: Component): SlotFn => (props, push, parent) => {
    push(ssrRenderComponent(Failing, { item: props.item }, null, parent))
  }

  it.each<[string, SlotFn]>([
    ['a slot function', (props, push) => { push(`<b>${props.item.name}</b>`) }],
    ['async setup', renderFailing(defineComponent({ props: ['item'], async setup (props: any) { await Promise.resolve(); return props.item.name } }))],
    ['render', renderFailing(defineComponent({ props: ['item'], ssrRender: (ctx: any, push: Push) => { push(ctx.item.name) } }))],
  ])('leaves out a slot whose component fails in %s, without reaching the app error handler', async (_, row) => {
    const { slots } = await render(Skeleton, () => ({
      default: (_, push) => { push('<b>d</b>') },
      row,
    }), { allSlots: true })
    expect(slots).toEqual({ default: '<b>d</b>' })
  })

  it('gives nested targets and page slot placeholders in a captured slot their markers', async () => {
    const Async = defineComponent({
      async setup () {
        await new Promise(resolve => setTimeout(resolve))
        return () => h('u', 'async')
      },
    })
    const { context, nonce, slots } = await render(Skeleton, rootSlots => ({
      default: (_, push, parent) => {
        push(ssrRenderClientComponent(Child, { msg: 'in' }, null, parent, { chunk: CHUNK }))
        islandSsrRenderSlot(rootSlots, 'page', {}, null, push as any, parent)
        push(ssrRenderComponent(Async, null, null, parent))
      },
    }), { allSlots: true })
    expect((slots as Record<string, string>).default).toBe([
      `<!--i:c:${nonce}${encodeMarker([{ msg: 'in' }, CHUNK, 'default'])}--><span>in</span><!--[--><!--]--><!--/i:c:${nonce}-->`,
      `<!--i:s:${nonce}${encodeMarker(['page', {}, null, ''])}--><!--/i:s:${nonce}-->`,
      '<u>async</u>',
    ].join(''))
    expect(context.islands.chunks).toEqual({ [CHUNK]: '/_nuxt/child.js' })
  })
})

describe('ssrRenderSlot', () => {
  const SCOPE_ID = 'data-v-island-s'

  // Universal child rendering its own `<slot>`, which is never the island root's.
  const Universal = defineComponent({
    ssrRender (ctx: any, push: Push, parent: ComponentInternalInstance) {
      push('<section>')
      islandSsrRenderSlot(ctx.$slots, 'default', {}, (fallbackPush: HtmlPush) => { fallbackPush('<i>child fallback</i>') }, push as any, parent)
      push('</section>')
    },
  })

  const Root = defineComponent({
    ssrRender (ctx: any, push: Push, parent: ComponentInternalInstance) {
      push('<div>')
      islandSsrRenderSlot(ctx.$slots, 'default', { msg: 'hi', onClick: () => {}, fn: () => {}, key: 'k', __proto__: null }, (fallbackPush: HtmlPush) => { fallbackPush('<i>fallback</i>') }, push as any, parent, SCOPE_ID)
      push(ssrRenderComponent(Universal, null, {
        // A root placeholder inside a child's slot content is still the root's.
        default: (_: unknown, slotPush: Push, slotParent: ComponentInternalInstance) => {
          islandSsrRenderSlot(ctx.$slots, 'named', {}, null, slotPush as any, slotParent)
        },
        _: 1,
      } as any, parent))
      push('</div>')
    },
  })

  function createIsland (context: { islands?: IslandRenderState }) {
    return createSSRApp({
      render: () => {
        const vnode = h(Root)
        if (context.islands) { context.islands.root = vnode }
        return vnode
      },
    })
  }

  it('writes each island root placeholder as an empty slot region with the fallback in its tuple', async () => {
    const context = islandContext()
    const nonce = context.islands.markers.nonce
    const html = await renderToString(createIsland(context), context)

    expect(html).toBe([
      '<div>',
      `<!--i:s:${nonce}${encodeMarker(['default', { msg: 'hi' }, SCOPE_ID, '<i>fallback</i>'])}--><!--/i:s:${nonce}-->`,
      '<section><!--[-->',
      `<!--i:s:${nonce}${encodeMarker(['named', {}, null, ''])}--><!--/i:s:${nonce}-->`,
      '<!--]--></section></div>',
    ].join(''))
  })

  it('keeps placeholders nested in a fallback inside its tuple', async () => {
    const context = islandContext()
    const nonce = context.islands.markers.nonce
    const Nested = defineComponent({
      ssrRender (ctx: any, push: Push, parent: ComponentInternalInstance) {
        islandSsrRenderSlot(ctx.$slots, 'outer', {}, (outerPush: HtmlPush) => {
          outerPush('<p>')
          islandSsrRenderSlot(ctx.$slots, 'inner', {}, (innerPush: HtmlPush) => { innerPush('in') }, outerPush as any, parent)
          outerPush('</p>')
        }, push as any, parent)
      },
    })
    const html = await renderToString(createSSRApp({
      render: () => {
        const vnode = h(Nested)
        context.islands.root = vnode
        return vnode
      },
    }), context)
    const inner = `<!--i:s:${nonce}${encodeMarker(['inner', {}, null, 'in'])}--><!--/i:s:${nonce}-->`
    expect(html).toBe(`<!--i:s:${nonce}${encodeMarker(['outer', {}, null, `<p>${inner}</p>`])}--><!--/i:s:${nonce}-->`)
  })

  it('writes the tuple of a root placeholder within client component slot HTML', async () => {
    const context = islandContext()
    const nonce = context.islands.markers.nonce
    const ClientRoot = defineComponent({
      ssrRender (ctx: any, push: Push, parent: ComponentInternalInstance) {
        push(ssrRenderClientComponent(Child, null, {
          default: (_: unknown, slotPush: Push, slotParent: ComponentInternalInstance) => {
            islandSsrRenderSlot(ctx.$slots, 'inner', {}, (fallbackPush: HtmlPush) => { fallbackPush('<i>fb</i>') }, slotPush as any, slotParent)
          },
          _: 1,
        } as any, parent, { chunk: CHUNK }))
      },
    })
    const html = await renderToString(createSSRApp({
      render: () => {
        const vnode = h(ClientRoot)
        context.islands.root = vnode
        return vnode
      },
    }), context)
    const slotHtml = `<!--i:s:${nonce}${encodeMarker(['inner', {}, null, '<i>fb</i>'])}--><!--/i:s:${nonce}-->`
    expect((readMarker(html, nonce) as unknown[])[3]).toEqual({ default: slotHtml })
  })

  it('leaves a universal child\'s own placeholder unmarked', async () => {
    const context = islandContext()
    const html = await renderToString(createSSRApp({
      render: () => {
        const vnode = h(Root)
        context.islands.root = vnode
        return h(Universal, null, { default: () => [h('b', 'page')] })
      },
    }), context)
    expect(html).toBe('<section><!--[--><b>page</b><!--]--></section>')
  })

  it('renders plain Vue output without a nonce or an island root', async () => {
    // Vue takes a child slot holding only an empty placeholder as empty,
    // and renders the child's fallback.
    const plain = '<div><!--[--><i>fallback</i><!--]--><section><!--[--><i>child fallback</i><!--]--></section></div>'
    expect(await renderToString(createIsland({}), {})).toBe(plain)
    const context = islandContext()
    expect(await renderToString(createSSRApp(Root), context)).toBe(plain)
  })
})

describe('renderIslandSlots', () => {
  const nonce = createMarkerNonce()
  const markers = createMarkerSet(nonce)
  // A placeholder as the island render writes it.
  const region = (tuple: unknown[]) => `<!--i:s:${nonce}${encodeMarker(tuple)}--><!--/i:s:${nonce}-->`

  function render (html: string, slots: Record<string, (props: any) => any>) {
    return renderToString(createSSRApp({ render: () => renderIslandSlots(html, markers, slots as any) }))
  }

  it('keeps HTML without slot regions as is', async () => {
    const html = `<div><!--i:s:${createMarkerNonce()}["default",null,null,""]--><!--/i:s:${nonce}--></div>`
    expect(await render(html, { default: () => [h('b', 'page')] })).toBe(html)
  })

  it('renders page slots in place of the regions, falling back to the marker HTML', async () => {
    const html = `<div>${region(['default', { n: 1 }, 'data-v-island-s', '<i>fb</i>'])}${region(['other', null, null, '<i>other fb</i>'])}</div>`
    const out = await render(html, { default: (props: { n: number }) => [h('b', `page ${props.n}`)] })

    expect(out).toBe([
      '<!--[--><div>',
      `<!--i:s:${nonce}${encodeMarker(['default', { n: 1 }, 'data-v-island-s', '<i>fb</i>'])}-->`,
      '<!--[--><b data-v-island-s>page 1</b><!--]-->',
      `<!--/i:s:${nonce}-->`,
      `<!--i:s:${nonce}${encodeMarker(['other', null, null, '<i>other fb</i>'])}-->`,
      '<!--[--><i>other fb</i><!--]-->',
      `<!--/i:s:${nonce}--></div><!--]-->`,
    ].join(''))
  })

  it('resolves regions nested in a fallback the page does not replace', async () => {
    const html = region(['outer', null, null, `<p>${region(['inner', null, null, 'inner fb'])}</p>`])
    const out = await render(html, { inner: () => [h('b', 'page')] })
    expect(out).toContain(`<!--[--><p><!--i:s:${nonce}${encodeMarker(['inner', null, null, 'inner fb'])}--><!--[--><b>page</b><!--]--><!--/i:s:${nonce}--></p><!--]-->`)
  })

  it('keeps a malformed or unclosed region as text', async () => {
    const html = `<div><!--i:s:${nonce}["__proto__",null,null,""]--><!--/i:s:${nonce}--><!--i:s:${nonce}["default",null,null,""]--><i>x</i></div>`
    expect(await render(html, { default: () => [h('b', 'page')] })).toBe(html)
  })
})
