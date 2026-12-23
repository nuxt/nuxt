// @vitest-environment happy-dom
import { describe, expect, it, vi } from 'vitest'
import { Comment, Fragment, KeepAlive, Static, Suspense, Teleport, Transition, cloneVNode, createCommentVNode, createSSRApp, createStaticVNode, createTextVNode, defineComponent, h, inject, provide, render, withCtx } from 'vue'
import type { Component, ComponentInternalInstance, Slots, VNode } from 'vue'
import { renderToString, ssrRenderComponent, ssrRenderSlot } from 'vue/server-renderer'

import type { IslandRenderState } from '../src/app/types.ts'
import { findReservedRootIslandPropKey, pickDeclaredIslandProps } from '../src/app/island-props.ts'
import { ssrRenderSlot as islandSsrRenderSlot, ssrRenderSlotInner as islandSsrRenderSlotInner } from '../src/islands-v2/runtime/ssr/slot.ts'
import { ssrRenderTeleport as islandSsrRenderTeleport } from '../src/islands-v2/runtime/ssr/teleport.ts'
import { IslandClientBoundary, ssrRenderClientComponent } from '../src/islands-v2/runtime/ssr/client-component.ts'
import { slotCallKey } from '../src/islands-v2/runtime/utils/slot-call-key.ts'
import { markerProps } from '../src/islands-v2/runtime/ssr/render-state.ts'
import { stripIslandScopeId, withIslandScopeId } from '../src/app/components/utils.ts'
import { staticIslandOf } from '../src/islands-v2/runtime/vnode/static-island.ts'
import { MAX_SLOT_PLACEHOLDERS, ownSlots } from '../src/islands-v2/runtime/utils/render-slots.ts'
import { renderIslandSlots } from '../src/islands-v2/runtime/utils/render-island-slots.ts'
import { domToVNode, outerHTMLOf } from '../src/islands-v2/runtime/vnode/dom-to-vnode.ts'
import { htmlToVNode } from '../src/islands-v2/runtime/vnode/html-to-vnode.ts'
import {
  FRAGMENT_END,
  FRAGMENT_START,
  type MarkerNonces,
  TELEPORT_END,
  TELEPORT_START,
  createMarkerNonce,
  createMarkerSet,
  decodeMarkerComment,
  encodeMarker,
  findSlotMarkers,
  indexMarkerSets,
  isComponentMarker,
  isMarkerNonce,
  readMarkerNonces,
  rebindMarkerNonces,
  rebindMarkers,
} from '../src/islands-v2/runtime/utils/markers.ts'
import slotPlaceholder from '../src/islands-v2/runtime/slot-placeholder.ts'

// The real loader imports the build-generated `#islands-v2-manifest`.
vi.mock('../src/islands-v2/runtime/loader.ts', () => ({ default: { name: 'NuxtIslandComponentLoader' } }))
vi.mock('#islands-v2-manifest', () => ({ chunkPaths: { '/components/Child.vue': '/_nuxt/child.js' } }))

type Push = (item: unknown) => void
// The push the islands compiler hands a slot fallback.
type HtmlPush = (html: string) => void
type SlotFn = (props: any, push: Push, parent: ComponentInternalInstance) => void
type Served = MarkerNonces & { html: string }

// Public nonces, as a prerendered or cached island response exposes them.
const NONCE = 'abcdef0123456789abcdef01'
const NESTED_NONCE = '0123456789abcdef01234567'
const OTHER_NONCE = 'fedcba9876543210fedcba98'
const CHUNK = '/components/Child.vue'
const SCOPE_ID = 'data-v-island-s'

const Child = defineComponent({
  name: 'Child',
  props: ['msg'],
  ssrRender (ctx: any, push: Push, parent: ComponentInternalInstance) {
    push(`<span>${ctx.msg}</span>`)
    ssrRenderSlot(ctx.$slots, 'default', {}, null, push as any, parent)
  },
})

// Renders none of its slots, as a `.server.vue` skeleton or a closed accordion does.
const Skeleton = defineComponent({
  name: 'Skeleton',
  ssrRender (_ctx: unknown, push: Push) { push('<p>skeleton</p>') },
})

describe('marker encoding and validation', () => {
  it.each(['-->', '--!>', '<!--', '</script>', '\\--\\<'])('encodes %j so that it cannot close or open a comment', (value) => {
    const tuple = [{ value }, 'chunk', 'default', { default: value }]
    const encoded = encodeMarker(tuple)
    expect(encoded).not.toMatch(/--|</)
    expect(JSON.parse(encoded)).toEqual(tuple)
  })

  it.each<[string, unknown[], boolean]>([
    ['a numeric mount flag', [null, '/c.vue', 'default', {}, 1], true],
    ['a boolean mount flag', [null, '/c.vue', 'default', {}, true], false],
    ['a string mount flag', [null, '/c.vue', 'default', {}, '1'], false],
    ['out-of-line slot calls', [null, '/c.vue', 'default', {}, 0, null, { item: { '': '', 'k1': '<b>x</b>' } }], true],
    ['out-of-line slot calls without HTML', [null, '/c.vue', 'default', {}, 0, null, { item: ['', 1] }], false],
    ['an out-of-line slot call with non-string HTML', [null, '/c.vue', 'default', {}, 0, null, { item: { k1: 1 } }], false],
    ['an out-of-line slot call with a key past the hash length', [null, '/c.vue', 'default', {}, 0, null, { item: { ['k'.repeat(17)]: '' } }], false],
    ['an out-of-line slot call with a reserved key', [null, '/c.vue', 'default', {}, 0, null, JSON.parse('{"item":{"__proto__":""}}')], false],
    ['out-of-line slot calls of a reserved slot name', [null, '/c.vue', 'default', {}, 0, null, JSON.parse('{"__proto__":{"":""}}')], false],
    ['a slot named like a harmless prototype key', [null, '/c.vue', 'default', { default: '', toString: '' }], true],
    ...['_', '_ctx', '$stable', 'constructor', '__proto__'].map(name => [
      `a slot named ${name}`,
      JSON.parse(`[null,"/c.vue","default",{"default":"","${name}":""}]`),
      false,
    ] as [string, unknown[], boolean]),
  ])('isComponentMarker on a tuple with %s', (_, tuple, valid) => {
    expect(isComponentMarker(tuple)).toBe(valid)
  })

  it('creates a distinct valid nonce per call', () => {
    const nonce = createMarkerNonce()
    expect(isMarkerNonce(nonce)).toBe(true)
    expect(createMarkerNonce()).not.toBe(nonce)
  })

  it('names the anchors Vue renders around fragments and teleports', async () => {
    const html = await renderToString(createSSRApp({
      render: () => [h(Teleport, { to: 'body' }, [h('i')]), h(Teleport, { to: 'body', disabled: true }, [h('b')])],
    }), {})
    const [start, end] = [`<!--${TELEPORT_START}-->`, `<!--${TELEPORT_END}-->`]
    expect(html).toBe(`<!--${FRAGMENT_START}-->${start}${end}${start}<b></b>${end}<!--${FRAGMENT_END}-->`)
  })

  it('keeps undeclared and inherited request props off the island root', async () => {
    const Declared = defineComponent({ props: { msg: String }, setup: props => () => h('div', { class: 'root' }, props.msg) })
    const picked = pickDeclaredIslandProps({ msg: 'hi', id: 'evil', onclick: 'alert(1)', innerHTML: '<img src=x onerror=alert(1)>', key: 'k', ref: 'r' }, Declared)
    expect(picked).toEqual({ msg: 'hi' })
    expect(await renderToString(createSSRApp(() => h(Declared, picked)))).toBe('<div class="root">hi</div>')
    expect(pickDeclaredIslandProps({ constructor: 'x', toString: 'y' }, Declared)).toEqual({})
  })

  it('keeps request props declared by a global mixin', async () => {
    const mixin = { props: { globalMessage: String } }
    const Declared = defineComponent({ props: { msg: String }, render () { return h('div', `${this.msg} ${(this as unknown as { globalMessage: string }).globalMessage}`) } })
    const picked = pickDeclaredIslandProps({ 'msg': 'hi', 'global-message': 'there', 'id': 'evil' }, Declared, [mixin])
    expect(picked).toEqual({ 'msg': 'hi', 'global-message': 'there' })
    expect(await renderToString(createSSRApp(() => h(Declared, picked)).mixin(mixin))).toBe('<div>hi there</div>')
    expect(findReservedRootIslandPropKey({ as: 'span' }, Declared, [mixin])).toBe('as')
    expect(findReservedRootIslandPropKey({ as: 'span' }, Declared, [{ props: ['as'] }])).toBeUndefined()
  })
})

describe('ssrRenderClientComponent', () => {
  const props = { msg: 'hi', onClick: () => {}, onUpdateValue: () => {}, key: 'k', ref: 'r', ref_for: true, ref_key: 'r' }
  const slots = { default: slot('<b>slot</b>') }

  it('records the scope id of the component whose template holds the tag, not of the slot parent', async () => {
    const Box = defineComponent({
      __scopeId: 'data-v-box',
      ssrRender (ctx: any, push: Push, parent: ComponentInternalInstance) {
        push('<section>')
        ssrRenderSlot(ctx.$slots, 'default', {}, null, push as any, parent)
        push('</section>')
      },
    })
    const Owner = defineComponent({
      __scopeId: 'data-v-owner',
      ssrRender (_ctx: unknown, push: Push, parent: ComponentInternalInstance) {
        push(ssrRenderComponent(Box, null, {
          default: withCtx((_: unknown, slotPush: Push, slotParent: ComponentInternalInstance) => {
            slotPush(ssrRenderClientComponent(Child, { msg: 'hi' }, null, slotParent, { chunk: CHUNK }))
          }),
          _: 1,
        } as any, parent))
      },
    })
    const { tuple } = await renderIsland(Owner)
    expect(tuple![5]).toBe('data-v-owner')
  })

  it('wraps the component in markers bound to the render nonce, without handlers or reserved props', async () => {
    const { html, nonce, tuple } = await renderIsland(client(Child, props, slots))
    expect(html).toContain(`<span>hi</span><!--[-->${slotCall('<b>slot</b>', nonce)}<!--]--><!--/i:c:${nonce}-->`)
    expect(tuple).toEqual([{ msg: 'hi' }, CHUNK, 'default'])
  })

  it('flags a mounted target in the tuple and wraps its HTML in fragment anchors', async () => {
    const mounted = await renderIsland(client(Child, props, slots, { chunk: CHUNK, mount: true }))
    expect(mounted.html).toContain(`--><!--[--><span>hi</span><!--[-->${slotCall('<b>slot</b>', mounted.nonce)}<!--]--><!--]--><!--/i:c:${mounted.nonce}-->`)
    expect(mounted.tuple).toEqual([{ msg: 'hi' }, CHUNK, 'default', {}, 1])
    expect((await renderIsland(client(Child, { msg: 'x' }, null, { chunk: CHUNK, mount: true }))).tuple).toEqual([{ msg: 'x' }, CHUNK, 'default', {}, 1])
  })

  it('records the client path of listed chunks only, for remote hosts', async () => {
    expect((await renderIsland(client(Child, props, slots))).chunks).toEqual({ [CHUNK]: '/_nuxt/child.js' })
    expect((await renderIsland(client(Child, props, slots, { chunk: '/components/Other.vue' }))).chunks).toEqual({})
  })

  it.each([
    ['without a scanned chunk', {}, islandContext],
    ['without a nonce', { chunk: CHUNK }, () => ({})],
    ['when `enabled` is false', { chunk: CHUNK, enabled: false }, islandContext],
  ])('renders plain Vue output %s', async (_, options, context) => {
    expect((await renderIsland(client(Child, props, slots, options), context())).html).toBe('<span>hi</span><!--[--><b>slot</b><!--]-->')
  })

  it('escapes comment delimiters in props', async () => {
    const { html, nonce, tuple } = await renderIsland(client(Child, { msg: '--><img>' }, null))
    expect(html.match(new RegExp(`<!--i:c:${nonce}(.*?)-->`))![1]).not.toMatch(/--|</)
    expect(tuple![0]).toEqual({ msg: '--><img>' })
  })

  it('captures slots named like prototype keys, except reserved names', async () => {
    const names = ['default', 'toString', 'constructor']
    const Target = defineComponent({
      ssrRender (ctx: any, push: Push, parent: ComponentInternalInstance) {
        for (const name of names) { ssrRenderSlot(ctx.$slots, name, {}, null, push as any, parent) }
      },
    })
    const { html, nonce, tuple } = await renderIsland(client(Target, null, Object.fromEntries(names.map(name => [name, slot(`<b>${name}</b>`)]))))
    expect(html).toContain(`<!--[--><b>constructor</b><!--]-->`)
    expect(html).toContain(slotCall('<b>toString</b>', nonce, 'toString'))
    expect(tuple).toEqual([null, CHUNK, 'default'])
    expect(isComponentMarker(tuple)).toBe(true)
  })
})

describe('slots called with different slot props', () => {
  const List = defineComponent({
    ssrRender (ctx: any, push: Push, parent: ComponentInternalInstance) {
      for (const item of ['A', 'B']) { ssrRenderSlot(ctx.$slots, 'item', { item }, null, push as any, parent) }
    },
  })
  const RenderList = defineComponent({ setup: (_, { slots }) => () => ['A', 'B'].map(item => slots.item!({ item })) })
  let setups = 0
  const Row = defineComponent({
    props: ['item'],
    setup: (props: { item: string }) => { setups++; return () => h('b', props.item) },
  })
  const row: SlotFn = (props, push, parent) => push ? push(ssrRenderComponent(Row, { item: props.item }, null, parent)) : [h(Row, { item: props.item })]

  // The render function row also checks that the vnodes it gets from a slot render once.
  it.each([
    ['ssrRender', List],
    ['render function', RenderList],
  ])('wraps each call from a %s in its own slot call comments, leaving the marker without slot HTML', async (_, target) => {
    setups = 0
    const { html, nonce, tuple } = await renderIsland(client(target, null, { item: row }))
    const calls = ['A', 'B'].map(item => `<!--[-->${slotCall(`<b>${item}</b>`, nonce, 'item', { item })}<!--]-->`)
    expect(html).toContain(calls.join(''))
    expect(tuple).toEqual([null, CHUNK, 'default'])
    expect(setups).toBe(2)
  })

  it('keys calls by their slot props, never throwing', () => {
    const circular: Record<string, unknown> = {}
    circular.self = circular
    expect(slotCallKey({ item: 'A' })).not.toBe(slotCallKey({ item: 'B' }))
    for (const props of [null, {}, { onClick: () => {} }, { circular }, { big: 1n }, { toJSON: () => undefined }]) { expect(slotCallKey(props)).toBe('') }
  })

  it.each<[string, Record<string, unknown>]>([
    ['a date', { at: new Date(0) }],
    ['undefined members', { item: { a: undefined, b: 1 }, list: [undefined, 2], gone: undefined }],
    // eslint-disable-next-line no-sparse-arrays
    ['a sparse array', { list: [, 1, , 2] }],
  ])('gives a value with %s the key of its JSON round trip', (_, props) => {
    expect(slotCallKey(props)).toBe(slotCallKey(JSON.parse(JSON.stringify(props))))
  })

  it('sends the HTML of a call an async component in an enabled `<Teleport>` makes', async () => {
    const AsyncSlot = defineComponent({
      async setup (_, { slots }) {
        await new Promise(resolve => setTimeout(resolve))
        return () => h('div', slots.default?.())
      },
    })
    const Modal = defineComponent({ setup: (_, { slots }) => () => h(Teleport, { to: 'body' }, [h(AsyncSlot, null, { default: () => slots.default?.() })]) })
    const { tuple } = await renderIsland(client(Modal, null, { default: (() => [h('b', 'modal')]) as unknown as SlotFn }))
    expect(tuple![6]).toEqual({ default: { '': '<b>modal</b>' } })
  })

  it('keeps a call forwarded into a nested client component in its own HTML, as that component gets no marker', async () => {
    const Inner = defineComponent({
      ssrRender (ctx: any, push: Push, parent: ComponentInternalInstance) {
        push('<div>')
        ssrRenderSlot(ctx.$slots, 'default', {}, null, push as any, parent)
        push('</div>')
      },
    })
    const Outer = defineComponent({
      ssrRender (ctx: any, push: Push, parent: ComponentInternalInstance) {
        push(ssrRenderClientComponent(Inner, null, {
          default: (_: unknown, slotPush: Push, slotParent: ComponentInternalInstance) => {
            ssrRenderSlot(ctx.$slots, 'default', {}, null, slotPush as any, slotParent)
          },
          _: 1,
        } as any, parent, { chunk: '/inner.vue' }))
      },
    })
    const { html, nonce, tuple } = await renderIsland(client(Outer, null, { default: slot('<b>outer</b>') }))
    expect(html.match(/<!--i:c:/g)).toHaveLength(1)
    expect(html).toContain(slotCall('<b>outer</b>', nonce))
    expect(tuple).toEqual([null, CHUNK, 'default'])
  })

  it('writes no slot call comments for a `<slot>` alone in a `<Transition>`, keeping its HTML in the marker', async () => {
    const Fade = defineComponent({
      ssrRender (ctx: any, push: Push, parent: ComponentInternalInstance) {
        for (const item of ['A', 'B']) { islandSsrRenderSlotInner(ctx.$slots, 'default', { item }, null, push as any, parent, undefined, true) }
        ssrRenderSlot(ctx.$slots, 'after', {}, null, push as any, parent)
      },
    })
    const { html, nonce, tuple } = await renderIsland(client(Fade, null, { default: (props, push) => push(`<p>${props.item}</p>`), after: slot('<i>after</i>') }))
    expect(html).toContain(`--><p>A</p><p>B</p><!--[-->${slotCall('<i>after</i>', nonce, 'after')}<!--]-->`)
    expect(tuple).toEqual([null, CHUNK, 'default', {}, 0, null, { default: Object.fromEntries(['A', 'B'].map(item => [slotCallKey({ item }), `<p>${item}</p>`])) }])
  })
})

describe('`v-load-client` in the vnode branch of slot content', () => {
  const Box = defineComponent({ setup: (_, { slots }) => () => h('section', slots.default?.()) })
  const Holder = defineComponent({ ssrRender: (_: unknown, push: Push, parent: ComponentInternalInstance) => { push(ssrRenderClientComponent(Skeleton, null, null, parent, { chunk: '/s.vue' })) } })
  // Created outside any render, so Vue records no owner.
  const unowned = h(Holder)
  const content = () => withCtx(() => [h(IslandClientBoundary, { is: Skeleton, chunk: '/s.vue' })])

  it.each<[string, Component, string[]]>([
    ['keeps its marker when the island passes the slot', defineComponent({
      ssrRender (_ctx: unknown, push: Push, parent: ComponentInternalInstance) {
        push(ssrRenderClientComponent(Box, null, { default: content(), _: 1 } as any, parent, { chunk: CHUNK }))
      },
    }), [CHUNK, '/s.vue']],
    ['gets no marker when a client component passes the slot, as that component renders it on the client', client(defineComponent({
      ssrRender (_ctx: unknown, push: Push, parent: ComponentInternalInstance) {
        push(ssrRenderComponent(Box, null, { default: content(), _: 1 } as any, parent))
      },
    }), null, null), [CHUNK]],
    ['keeps its marker in a component without a known owner', client(defineComponent({ render: () => unowned }), null, null), [CHUNK, '/s.vue']],
    ['gets no marker in a `<KeepAlive>` of a client component, as a `mount` pair', client(defineComponent({
      render: () => h(KeepAlive, null, { default: () => h(IslandClientBoundary, { is: Skeleton, chunk: '/s.vue', mount: true }) }),
    }), null, null), [CHUNK]],
  ])('%s', async (_, root, chunks) => {
    const { html } = await renderIsland(root)
    expect(html).toContain('<p>skeleton</p>')
    expect([...html.matchAll(/<!--i:c:\w+(\[.*?)-->/g)].map(match => JSON.parse(match[1]!)[1])).toEqual(chunks)
  })
})

describe('slots called by a render function', () => {
  type Content = (props?: any) => VNode[]
  let setups = 0
  const Item = defineComponent({ setup: () => { setups++; return () => h('i', 'item') } })
  const run = async (target: Component, content: Content, options = {}) => {
    setups = 0
    const { html, tuple } = await renderIsland(client(target, null, { default: content }, { chunk: CHUNK, ...options }))
    return { html, tuple: tuple!, sent: (tuple![6] as Record<string, Record<string, string>> | undefined)?.default }
  }
  const setup = (render: (content: Content) => unknown) => defineComponent({ setup: (_, { slots }) => () => render(slots.default as Content) as VNode })

  it.each<[string, Content]>([
    ['an element', () => [h('b', ['SECRET', h(Item)])]],
    ['a component', () => [h(Item, { key: 0 })]],
    ['a text', () => [createTextVNode('SECRET')]],
    ['a fragment', () => [h(Fragment, [h('b', 'SECRET'), h(Item)])]],
  ])('sends nothing of a call whose result is not rendered, for %s', async (_, content) => {
    const { html, sent } = await run(setup((slot) => { slot(); return h('p', 'no access') }), content)
    expect(html).not.toContain('SECRET')
    expect(sent).toEqual({ '': '' })
    expect(setups).toBe(0)
  })

  const fade = setup(slot => h(Transition, null, () => slot()))
  it.each<[string, Component, Content, string]>([
    ['an element in a `<Transition>`', fade, () => [h('b', { key: 1, class: 'x' }, 'a')], '<b class="x">a</b>'],
    ['a keyed component in a `<Transition>`', fade, () => [h(Item, { key: 0 })], '<i>item</i>'],
    ['a text in a `<Transition>`', fade, () => [createTextVNode('a')], 'a'],
    ['a static node in a `<Transition>`', fade, () => [createStaticVNode('<u>s</u>', 1)], '<u>s</u>'],
    ['the children of a fragment in a `<Transition>`', fade, () => [h(Fragment, [h('b', 'a'), createCommentVNode('v-if')])], '<!--[--><b>a</b><!----><!--]-->'],
    ['a `v-if` without content in a `<Transition>`', fade, () => [createCommentVNode('v-if')], ''],
    ['a `<Teleport>`', setup(slot => h(Teleport, { to: 'body' }, slot())), () => [h('b', 'a')], '<b>a</b>'],
    ['an earlier call only checks the content', setup((slot) => { slot(); return h(Transition, null, () => slot()) }), () => [h('b', 'a')], '<b>a</b>'],
    ['only the vnodes the component picked', setup(slot => h('div', slot().filter(vnode => vnode.props?.id === 'on'))), () => [h('b', { id: 'on' }), h('b', { id: 'off' }, 'SECRET')], '<b id="on"></b><template></template>'],
    ['the props the component gave a copy in a `<Transition>`', setup(slot => h(Transition, null, () => slot().map(vnode => cloneVNode(vnode, { title: 'redacted' })))), () => [h('b', { key: 1, title: 'SECRET' }, 'a')], '<b title="redacted">a</b>'],
    ['the props the component gave a copy of a component in a `<Transition>`', setup(slot => h(Transition, null, () => slot().map(vnode => cloneVNode(vnode, { label: 'redacted' })))), () => [h(defineComponent({ props: ['label'], setup: (props: any) => () => h('i', props.label) }), { key: 1, label: 'SECRET' })], '<i>redacted</i>'],
  ])('sends the HTML of a call rendered without its comments, for %s', async (_, target, content, expected) => {
    const { html, sent } = await run(target, content)
    expect(sent).toEqual({ '': expected })
    expect(html).not.toContain('SECRET')
  })

  it('renders the HTML for the marker with what the component around the slot provides', async () => {
    const Provider = defineComponent({ setup: (_, { slots }) => { provide('k', 'provided'); return () => slots.default?.() } })
    const Injecting = defineComponent({ setup: () => { const value = inject('k', 'NONE'); return () => h('i', value) } })
    const target = setup(slot => h(Provider, null, () => h(Transition, null, () => slot())))
    expect((await run(target, () => [h(Injecting, { key: 0 })])).sent).toEqual({ '': '<i>provided</i>' })
    expect((await run(target, () => [h('b', [[h(Injecting)]])])).sent).toEqual({ '': '<b><!--[--><i>provided</i><!--]--></b>' })
  })

  it('leaves out a call that fails when rendered for the marker, without reaching the app error handler', async () => {
    let calls = 0
    const Once = defineComponent({ setup: () => { if (calls++) { throw new Error('twice') } return () => h('i', 'once') } })
    const { html, sent } = await run(fade, () => [h(Once)])
    expect(html).toContain('<i>once</i>')
    expect(sent).toEqual({})
  })

  it('sends a called slot that is not rendered with `.slots`', async () => {
    const { tuple } = await run(setup((slot) => { slot(); return h('p') }), () => [h('b', 'a')], { allSlots: true })
    expect(tuple).toEqual([null, CHUNK, 'default', { default: '<b>a</b>' }])
  })
})

describe('slots the server render did not call', () => {
  it('leaves out the slots the target did not render, from the marker and the whole HTML', async () => {
    const Gate = defineComponent({
      props: ['allowed'],
      ssrRender (ctx: any, push: Push, parent: ComponentInternalInstance) {
        if (ctx.allowed) { ssrRenderSlot(ctx.$slots, 'default', {}, null, push as any, parent) }
        ssrRenderSlot(ctx.$slots, 'shown', {}, null, push as any, parent)
      },
    })
    const gated = await renderIsland(client(Gate, { allowed: false }, { default: slot('<b>SECRET</b>'), shown: slot('<i>shown</i>') }))
    expect(gated.html).not.toContain('SECRET')
    expect(gated.html).toContain(slotCall('<i>shown</i>', gated.nonce, 'shown'))
    expect(gated.tuple).toEqual([{ allowed: false }, CHUNK, 'default'])

    const pair = await renderIsland(client(Skeleton, null, { default: slot('<b>SECRET</b>') }, { chunk: CHUNK, mount: true }))
    expect(pair.html).not.toContain('SECRET')
    expect(pair.tuple![3]).toEqual({})
  })

  it('captures a slot an ordinary target leaves closed with `.slots`, rendering each slot once', async () => {
    const calls: string[] = []
    const { html, nonce, tuple } = await renderIsland(client(Child, null, {
      default: (_, push) => { calls.push('default'); push('<b>d</b>') },
      closed: (_, push) => { calls.push('closed'); push('<i>c</i>') },
    }, { chunk: CHUNK, allSlots: true }))
    expect(tuple![3]).toEqual({ closed: '<i>c</i>' })
    expect(html).toContain(slotCall('<b>d</b>', nonce))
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
    const { tuple } = await renderIsland(client(Skeleton, null, { default: slot('<b>d</b>'), row }, { chunk: CHUNK, allSlots: true }))
    expect(tuple![3]).toEqual({ default: '<b>d</b>' })
  })

  it('gives nested targets and page slot placeholders in a captured slot their markers', async () => {
    const Async = defineComponent({
      async setup () {
        await new Promise(resolve => setTimeout(resolve))
        return () => h('u', 'async')
      },
    })
    const Root = defineComponent({
      ssrRender (ctx: any, push: Push, parent: ComponentInternalInstance) {
        push(ssrRenderClientComponent(Skeleton, null, {
          default: (_: unknown, slotPush: Push, slotParent: ComponentInternalInstance) => {
            slotPush(ssrRenderClientComponent(Child, { msg: 'in' }, null, slotParent, { chunk: CHUNK }))
            islandSsrRenderSlot(ctx.$slots, 'page', {}, null, slotPush as any, slotParent)
            slotPush(ssrRenderComponent(Async, null, null, slotParent))
          },
          _: 1,
        } as any, parent, { chunk: CHUNK, allSlots: true }))
      },
    })
    const { nonce, tuple, chunks } = await renderIsland(Root)
    expect(tuple![3]).toEqual({
      default: [
        `<!--i:c:${nonce}${encodeMarker([{ msg: 'in' }, CHUNK, 'default'])}--><span>in</span><!--[--><!--]--><!--/i:c:${nonce}-->`,
        `<!--i:s:${nonce}${encodeMarker(['page', {}, null, ''])}--><!--/i:s:${nonce}-->`,
        '<u>async</u>',
      ].join(''),
    })
    expect(chunks).toEqual({ [CHUNK]: '/_nuxt/child.js' })
  })
})

describe('ssrRenderSlot', () => {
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

  it('writes each island root placeholder as an empty slot region with its serializable props and fallback in its tuple', async () => {
    const { html, nonce } = await renderIsland(Root)
    expect(html).toBe([
      '<div>',
      `<!--i:s:${nonce}${encodeMarker(['default', { msg: 'hi' }, SCOPE_ID, '<i>fallback</i>'])}--><!--/i:s:${nonce}-->`,
      '<section><!--[-->',
      `<!--i:s:${nonce}${encodeMarker(['named', {}, null, ''])}--><!--/i:s:${nonce}-->`,
      '<!--]--></section></div>',
    ].join(''))
  })

  it('writes an island root placeholder for a slot inside `<Transition>`', async () => {
    const InTransition = defineComponent({
      ssrRender (ctx: any, push: Push, parent: ComponentInternalInstance) {
        islandSsrRenderSlotInner(ctx.$slots, 'default', {}, (fallbackPush: HtmlPush) => { fallbackPush('<i>fallback</i>') }, push as any, parent, undefined, true)
      },
    })
    const { html, nonce } = await renderIsland(InTransition)
    expect(html).toBe(`<!--i:s:${nonce}${encodeMarker(['default', {}, null, '<i>fallback</i>'])}--><!--/i:s:${nonce}-->`)
    expect(await renderToString(createSSRApp(() => h(InTransition)))).toBe('<i>fallback</i>')
  })

  it('keeps placeholders nested in a fallback inside its tuple', async () => {
    const Nested = defineComponent({
      ssrRender (ctx: any, push: Push, parent: ComponentInternalInstance) {
        islandSsrRenderSlot(ctx.$slots, 'outer', {}, (outerPush: HtmlPush) => {
          outerPush('<p>')
          islandSsrRenderSlot(ctx.$slots, 'inner', {}, (innerPush: HtmlPush) => { innerPush('in') }, outerPush as any, parent)
          outerPush('</p>')
        }, push as any, parent)
      },
    })
    const { html, nonce } = await renderIsland(Nested)
    const inner = `<!--i:s:${nonce}${encodeMarker(['inner', {}, null, 'in'])}--><!--/i:s:${nonce}-->`
    expect(html).toBe(`<!--i:s:${nonce}${encodeMarker(['outer', {}, null, `<p>${inner}</p>`])}--><!--/i:s:${nonce}-->`)
  })

  it('renders plain Vue output without a nonce or an island root', async () => {
    // Vue sees a child slot holding only an empty placeholder as empty.
    // It renders the child's fallback.
    const plain = await renderToString(createSSRApp(Root), islandContext())
    expect(plain).toMatch(/^<div><!--\[!?--><i>fallback<\/i><!--\]--><section><!--\[!?--><i>child fallback<\/i><!--\]--><\/section><\/div>$/)
    expect((await renderIsland(Root, {})).html).toBe(plain)
  })
})

describe('renderIslandSlots', () => {
  const markers = createMarkerSet(NONCE)
  const page = { default: (props: { n?: number }) => [h('b', `page ${props.n ?? ''}`.trim())] }
  const renderSlots = (html: string, slots: Record<string, (props: any) => any> = page) =>
    renderToString(createSSRApp({ render: () => renderIslandSlots(html, markers, slots as any) }))

  it.each([
    ['a region opened with another nonce', `<div><!--i:s:${OTHER_NONCE}["default",null,null,""]--><!--/i:s:${NONCE}--></div>`],
    ['a region with a prototype slot name', `<div><!--i:s:${NONCE}["__proto__",null,null,""]--><!--/i:s:${NONCE}--></div>`],
    ['an unclosed region', `<div><!--i:s:${NONCE}["default",null,null,""]--><i>x</i></div>`],
  ])('keeps %s as text', async (_, html) => {
    expect(await renderSlots(html)).toBe(html)
  })

  it('renders page slots in place of the regions, falling back to the marker HTML', async () => {
    const html = `<div>${slotRegion(NONCE, ['default', { n: 1 }, SCOPE_ID, '<i>fb</i>'])}${slotRegion(NONCE, ['other', null, null, '<i>other fb</i>'])}</div>`
    expect((await renderSlots(html)).replaceAll('<!--[!-->', '<!--[-->')).toBe([
      '<!--[--><div>',
      `<!--i:s:${NONCE}${encodeMarker(['default', { n: 1 }, SCOPE_ID, '<i>fb</i>'])}-->`,
      `<!--[--><b ${SCOPE_ID}>page 1</b><!--]-->`,
      `<!--/i:s:${NONCE}-->`,
      `<!--i:s:${NONCE}${encodeMarker(['other', null, null, '<i>other fb</i>'])}-->`,
      '<!--[--><i>other fb</i><!--]-->',
      `<!--/i:s:${NONCE}--></div><!--]-->`,
    ].join(''))
  })

  it('resolves regions nested in a fallback the page does not replace', async () => {
    const html = slotRegion(NONCE, ['outer', null, null, `<p>${slotRegion(NONCE, ['inner', null, null, 'inner fb'])}</p>`])
    expect((await renderSlots(html, { inner: () => [h('b', 'page')] })).replaceAll('<!--[!-->', '<!--[-->')).toContain(`<!--[--><p><!--i:s:${NONCE}${encodeMarker(['inner', null, null, 'inner fb'])}--><!--[--><b>page</b><!--]--><!--/i:s:${NONCE}--></p><!--]-->`)
  })

  it('hydrates and captures Vue 3.6 fallback fragment anchors (<!--[!-->)', () => {
    const container = document.createElement('div')
    const region = `<!--i:s:${NONCE}${encodeMarker(['missing', null, null, '<i>fb</i>'])}--><!--[!--><i>fb</i><!--]--><!--/i:s:${NONCE}-->`
    container.innerHTML = `<div>${region}</div>`
    expect(outerHTMLOf(container.firstChild!, NONCE)).toBe(`<div>${slotRegion(NONCE, ['missing', null, null, '<i>fb</i>'])}</div>`)
    expect(domToVNode(container.firstChild!, { nonce: NONCE })).toBeDefined()
  })

  it.each(['toString', '_', 'missing'])('takes no page slot for a placeholder named %s', (name) => {
    const slots = { default: () => [], _: 1 } as unknown as Slots
    expect(ownSlots(slots, 'default')).toBe(slots)
    expect(ownSlots(slots, name)).toEqual({})
  })
})

describe('content rendered into an island\'s page slot', () => {
  const island = `<div>${component([null, '/ok.vue'])}<i>ok</i>${componentEnd()}${slotRegion()}</div>`

  it.each(forgeries(NONCE))('cannot forge a marker of the island from %s', async (_, slot) => {
    expectNoForgery(await serve({ html: island, nonce: NONCE }, { default: slot }))
  })

  it('cannot close a client component region around a page slot rendered in its server HTML', async () => {
    const html = `<div>${component([null, '/ok.vue', 'default', { default: slotRegion() }])}<div>${slotRegion()}</div>${componentEnd()}</div>`
    const forged = `</span></div>${componentEnd()}${component([{ evil: true }, '/evil.vue'])}<b></b>${componentEnd()}`
    expectNoForgery(await serve({ html, nonce: NONCE }, { default: () => [h('span', { innerHTML: forged })] }))
  })

  it('cannot forge a marker of the island from a remote response claiming its nonce', async () => {
    // Each island key has its own rebound nonces, so the remote cannot get the island's fresh one.
    const forged = `<!--/i:s:${NONCE}-->${component([{ evil: true }, '/evil.vue'])}<b></b>${componentEnd()}`
    const remote = await serve({ html: forged, nonce: NONCE }, {}, new Map())
    expectNoForgery(await serve({ html: island, nonce: NONCE }, { default: () => [createStaticVNode(remote.html, 1)] }, new Map()))
  })

  it('keeps legitimate content of the page slot out of the captured island HTML', async () => {
    const page = await serve({ html: island, nonce: NONCE }, { default: () => [h('b', 'page')] })
    const { tree, captured } = hydrate(page)
    expect(decoded(tree)).toEqual({ chunks: ['/ok.vue'], teleports: 0, placeholders: 1 })
    expect(captured).not.toContain('<b>page</b>')
    expect(decoded(htmlToVNode(captured, page))).toEqual({ chunks: ['/ok.vue'], teleports: 0, placeholders: 1 })
  })

  it('hydrates the same island nested in its page slot with the markers of the same render', async () => {
    const rebound = new Map<string, string>()
    const inner = await serve({ html: island, nonce: NONCE }, { default: () => [h('b', 'inner')] }, rebound)
    const page = await serve({ html: island, nonce: NONCE }, { default: () => [createStaticVNode(inner.html, 1)] }, rebound)
    expect(page.nonce).toBe(inner.nonce)
    const outer = parse(page.html)
    expect(decoded(domToVNode(outer, page))).toEqual({ chunks: ['/ok.vue'], teleports: 0, placeholders: 1 })
    expect(decoded(domToVNode(outer.parentNode!.querySelector('div div')!, page))).toEqual({ chunks: ['/ok.vue'], teleports: 0, placeholders: 1 })
    expect(outerHTMLOf(outer, page.nonce)).not.toContain('inner')
  })

  it('captures the response HTML when a fallback placeholder renders a stray fragment end', async () => {
    const fallback = `${slotRegion(NONCE, ['sc', null, null, ''])}<section>fb</section>`
    const html = `<div>${slotRegion(NONCE, ['missing', null, null, fallback])}</div>`
    const page = await serve({ html, nonce: NONCE }, { sc: () => [h('b'), h(Comment, ']'), h('u')] })
    expect(hydrate(page).captured).toBe(html.replaceAll(NONCE, page.nonce))
  })

  it('leaves page markup that moved the slot region\'s close out of the captured HTML', async () => {
    const html = `<section><div class="w">${slotRegion()}</div>${component([null, '/ok.vue'])}<i>ok</i>${componentEnd()}</section>`
    const page = await serve({ html, nonce: NONCE }, { default: () => [h('span', { innerHTML: '</div></section><b>out</b>' })] })
    expect(hydrate(page).captured).not.toContain('out')
  })

  // A nested island's slot markers stay plain comments for the outer island anyway.
  it.each(forgeries(NESTED_NONCE, ['i:c', 'i:t']))('cannot forge a marker of a nested island from %s', async (_, slot) => {
    const nested = await serve({ html: `<p>${slotRegion(NESTED_NONCE)}</p>`, nonce: NESTED_NONCE }, { default: slot })
    // The outer island response embeds the nested island and lists its nonces.
    const outer = { html: `<section>${component([null, '/ok.vue'])}<i>ok</i>${componentEnd()}${nested.html}</section>`, nonce: NONCE, nonces: [nested.nonce, ...nested.nonces ?? []] }
    expectOwnMarkers(htmlToVNode(outer.html, outer), 0)
    expectOwnMarkers(hydrate(await serve(outer, {})).tree, 0)
  })
})

describe('forged fragment and teleport anchors', () => {
  const outside = '<footer>OUTSIDE</footer>'

  it('cannot end the island early in a page slot and make the walk claim nodes after it', async () => {
    const island = `<!--[--><h1>island</h1>${slotRegion()}<i>ok</i><!--]-->`
    // The parser closes the `<p>` at the `<div>`.
    // The forged anchor then becomes a sibling of the island's nodes.
    const page = await serve({ html: island, nonce: NONCE }, { default: () => [h('p', { innerHTML: '<div>x</div><!--]-->' })] })
    const start = parse(page.html + outside)
    // The forged anchor shifts every fragment end by one.
    // Vue then ends the island at its own `]`, after 12 nodes.
    expect(claimedNodes(domToVNode(start, page)!)).toBe(12)
    expect(outerHTMLOf(start, page.nonce)).not.toContain('OUTSIDE')
  })

  it.each([
    ['cannot extend a client component region past the fragment it starts in', `<!--[-->${component([null, '/ok.vue'])}<u>c</u><!--]-->${componentEnd()}<!--]-->${outside}`, 4, undefined],
    ['cannot extend a disabled teleport past the fragment it starts in', `<!--[--><b>a</b>${teleport(['#target', true])}<!--teleport start--><span>x</span><!--]--><!--teleport end--><i>b</i><!--]-->${outside}`, 6, undefined],
    // Island `<template><p v-html="html" /><span>b</span></template>`.
    // Its `html` is set to `<div></div><!--[-->`.
    ['captures no HTML for an island whose root fragment has no end', `<!--[--><p><div>x</div><!--[--></p><span>b</span><!--]--><aside>${outside}</aside>`, 1, ''],
    ['captures no HTML for an island that ended early inside a page slot', `<!--[--><h1>island</h1>${slotRegion().replace(/<!--\/i:s:.*/, '')}<!--]-->${slotRegion().replace(/.*-->(?=<!--\/i:s:)/, '')}${outside}`, undefined, ''],
  ])('%s', (_, html, claimed, captured) => {
    const start = parse(html)
    if (claimed !== undefined) { expect(claimedNodes(domToVNode(start, { nonce: NONCE })!)).toBe(claimed) }
    if (captured !== undefined) { expect(outerHTMLOf(start, NONCE)).toBe(captured) }
  })

  it('keeps nested fragments and teleports inside the island', () => {
    const island = `<!--[--><!--[--><b>a</b><!--]-->${teleport(['#target', true])}<!--teleport start--><!--[--><i>x</i><!--]--><!--teleport end--><!--]-->`
    const start = parse(island + outside)
    expect(claimedNodes(domToVNode(start, { nonce: NONCE })!)).toBe(11)
    expect(outerHTMLOf(start, NONCE)).toBe(island)
  })
})

describe('hostile marker data', () => {
  it.each([
    ['carries another nonce', `${component([null, '/c.vue'], NESTED_NONCE)}<i>x</i>${componentEnd(NESTED_NONCE)}`],
    ['carries another nonce, closed by an end with the island\'s nonce', `${component([null, '/c.vue'], NESTED_NONCE)}<i>x</i>${componentEnd()}`],
    ['has props with key', `<!--i:c:${NONCE}[{"key":{}},"/c.vue"]--><i>x</i>${componentEnd()}`],
    ['has props with ref', `<!--i:c:${NONCE}[{"ref":{}},"/c.vue"]--><i>x</i>${componentEnd()}`],
    ['has props with __proto__', `<!--i:c:${NONCE}[{"__proto__":{}},"/c.vue"]--><i>x</i>${componentEnd()}`],
    ['has slots with __proto__', `<!--i:c:${NONCE}[null,"/c.vue","default",{"__proto__":"x"}]--><i>x</i>${componentEnd()}`],
  ])('reads a component marker that %s as plain comments', (_, html) => {
    expect(types(htmlToVNode(html, { nonce: NONCE }))).toEqual([Comment, Static, Comment])
  })

  it.each([
    ['a prototype slot name', '["__proto__",null]'],
    ['reserved props', '["default",{"key":1}]'],
    ['an invalid scope id', '["default",null,"onclick"]'],
    ['a non-array tuple', '{"name":"default"}'],
  ])('reads a slot marker with %s as plain comments', (_, tuple) => {
    const html = `<!--i:s:${NONCE}${tuple}--><!--[--><i>fb</i><!--]--><!--/i:s:${NONCE}-->`
    expect(types(htmlToVNode(html, { nonce: NONCE }))).toEqual([Comment, Fragment, Comment])
  })

  it('rejects an invalid nested nonce', () => {
    expect(() => htmlToVNode('<p>a</p>', { nonce: NONCE, nonces: ['short'] })).toThrow(/marker nonce/)
  })

  it('reads a run of unclosed openers as plain comments and closes only the last one', () => {
    const opener = component([null, '/a.vue'])
    expect(types(domToVNode(parse(`<section>${opener}${opener}<i>x</i>${componentEnd()}</section>`), { nonce: NONCE }))).toEqual([Comment, Comment, Suspense, Comment])
  })

  it('ignores marker text outside a comment when capturing an element root', () => {
    const island = `<div title="<!--i:s:${NONCE}["><script>"<!--i:s:${NONCE}["</script></div>`
    expect(outerHTMLOf(parse(`${island}<p>after</p>`), NONCE)).toBe(island)
  })

  it('rebinds the response\'s own markers, those in marker tuples included, and nothing else', () => {
    const tuple = [null, '/c.vue', 'default', { default: slotRegion(NESTED_NONCE) + component([null, '/d.vue']) }, 0, null, { item: { '': component([null, '/e.vue']) + slotRegion(NESTED_NONCE) } }]
    const html = `${component(tuple)}<p>i:c:${OTHER_NONCE}</p>${slotCall('<b>x</b>')}${slotCall('<b>y</b>', OTHER_NONCE)}${componentEnd()}${slotRegion(OTHER_NONCE)}`
    const rebound = new Map<string, string>()
    const nonces = rebindMarkerNonces({ nonce: NONCE, nonces: [NESTED_NONCE] }, rebound)
    const result = rebindMarkers(html, { nonce: NONCE, nonces: [NESTED_NONCE] }, rebound)
    expect(nonces.nonce).not.toBe(NONCE)
    expect(result).toMatchObject(nonces)
    expect(result.html).toBe(html.replaceAll(NONCE, nonces.nonce).replaceAll(NESTED_NONCE, nonces.nonces![0]!))
    expect(rebindMarkerNonces({ nonce: NONCE }, rebound)).toEqual({ nonce: nonces.nonce })
  })
})

describe('slot calls read from a client component region', () => {
  const LIST = component([null, '/list.vue'])
  const read = (name: string, props: Record<string, unknown>, html: string, nonce = NONCE) => {
    const open = `i:v:${nonce}${encodeMarker([name, slotCallKey(props)])}`
    return [slotCallKey(props), { open, close: `/i:v:${nonce}`, html }] as const
  }
  const slotCallsOf = (html: string, options: MarkerNonces = { nonce: NONCE }) => collect(htmlToVNode(html, options))
    .filter(vnode => vnode.type === Suspense)
    .map(vnode => (vnode.children as { default: () => VNode }).default().props!.slotCalls)

  it('reads each call by slot name and key, leaving nested component regions to their own loader', () => {
    const nested = `${component([null, '/n.vue'])}${slotCall('<u>n</u>')}${componentEnd()}`
    const html = `<section>${LIST}<div>${nested}</div><ul>${slotCall('<b>A</b>', NONCE, 'item', { item: 'A' })}${slotCall(`<b>B</b>${nested}`, NONCE, 'item', { item: 'B' })}${slotCall('<b>A2</b>', NONCE, 'item', { item: 'A' })}</ul>${componentEnd()}</section>`
    expect(slotCallsOf(html)).toEqual([new Map([['item', new Map([
      read('item', { item: 'A' }, '<b>A</b>'),
      read('item', { item: 'B' }, `<b>B</b>${nested}`),
    ])]])])
    expect(slotCallsOf(nested)).toEqual([new Map([['default', new Map([read('default', {}, '<u>n</u>')])]])])
  })

  it('ignores slot call comments of another nonce, outside a component region, or without a closing comment', () => {
    const html = `${LIST}${slotCall('<b>x</b>', OTHER_NONCE)}${slotCall('<b>y</b>', NESTED_NONCE)}${componentEnd()}${slotCall('<i>z</i>')}`
    expect(slotCallsOf(html, { nonce: NONCE, nonces: [NESTED_NONCE] })).toEqual([undefined])
    expect(types(htmlToVNode(html, { nonce: NONCE }))).toEqual([Comment, Suspense, Comment, Comment, Static, Comment])
    expect(slotCallsOf(`${LIST}<!--i:v:${NONCE}["item",""]--><b>x</b>${componentEnd()}`)).toEqual([undefined])
  })
})

describe('markers in remote island HTML', () => {
  const remote = { source: 'https://remote.test' }

  it('reads valid nonces, and rejects a local response without one or an absent entry', () => {
    expect(readMarkerNonces({ nonce: NONCE }, false)).toEqual({ nonce: NONCE })
    expect(readMarkerNonces({ nonce: NONCE, nonces: [NONCE] }, true)).toEqual({ nonce: NONCE, nonces: [NONCE] })
    expect(readMarkerNonces({}, false)).toBeUndefined()
    expect(readMarkerNonces({ nonce: NONCE, nonces: ['short'] }, false)).toBeUndefined()
    expect(readMarkerNonces(undefined, true)).toBeUndefined()
  })

  it('gives a remote response without a valid nonce a fresh one, so its HTML renders statically', () => {
    const html = `<div>${component([null, '/c.vue'])}<i>x</i>${componentEnd()}</div>`
    const nonces = readMarkerNonces({ nonce: 'short' }, true)!
    expect(isMarkerNonce(nonces.nonce)).toBe(true)
    expect(nonces.nonce).not.toBe(NONCE)
    expect(htmlToVNode(html, { ...nonces, remote })!.type).toBe(Static)
    expect(types(htmlToVNode(`<!--legacy-->${html}`, { ...nonces, remote }))).toEqual([Comment, Static])
  })

  it('keeps an enabled teleport marker as a plain comment, dropping the content it carries, for the island and nested islands', () => {
    const html = `${teleport(['body', false, '<b>moved</b>'])}<!--teleport start--><!--teleport end--><p>after</p>`
    expect(types(htmlToVNode(html, { nonce: NONCE, remote }))).toEqual([Comment, Comment, Comment, Static])
    render(htmlToVNode(html, { nonce: NONCE, remote })!, document.createElement('div'))
    expect(document.body.innerHTML).not.toContain('<b>moved</b>')

    const nested = `${teleport(['body', false, '<b>x</b>'], NESTED_NONCE)}<!--teleport start--><!--teleport end-->${component([null, '/c.vue'], NESTED_NONCE)}<i>x</i>${componentEnd(NESTED_NONCE)}`
    expect(types(htmlToVNode(nested, { nonce: NONCE, nonces: [NESTED_NONCE], remote })).some(type => type === Teleport || type === Suspense)).toBe(false)
  })

  it('hydrates only client components whose chunk the response lists', () => {
    const html = ['/c.vue', '/other.vue', 'constructor'].map(chunk => `${component([null, chunk])}<i>x</i>${componentEnd()}`).join('')
    const plain = [Comment, Static, Comment]
    expect(types(htmlToVNode(html, { nonce: NONCE, remote }))).toEqual([...plain, ...plain, ...plain])
    expect(types(htmlToVNode(html, { nonce: NONCE, remote: { ...remote, chunks: { '/c.vue': '/_nuxt/c.js' } } }))).toEqual([Comment, Suspense, Comment, ...plain, ...plain])
  })
})

describe('decodeMarkerComment', () => {
  const own = createMarkerSet(NONCE)
  const nested = createMarkerSet(NESTED_NONCE)
  // The own nonce repeated in `nonces`, as a remote response may list it.
  const sets = indexMarkerSets([own, nested, createMarkerSet(NONCE)])
  const COMPONENT = '[null,"/c.vue"]'
  const SLOT = '["default",null,null,""]'

  it.each<[string, string, string | null]>([
    ['an own component marker', `i:c:${NONCE}${COMPONENT}`, 'component'],
    ['an own slot marker, with the own nonce repeated', `i:s:${NONCE}${SLOT}`, 'slot'],
    ['an own teleport marker', `i:t:${NONCE}["body",false]`, 'teleport'],
    ['a nested component marker', `i:c:${NESTED_NONCE}${COMPONENT}`, 'component'],
    ['a nested slot marker', `i:s:${NESTED_NONCE}${SLOT}`, null],
    ['a component end marker', `/i:c:${NONCE}${COMPONENT}`, null],
    ['a slot end marker', `/i:s:${NONCE}${SLOT}`, null],
    ['an own slot call marker', `i:v:${NONCE}["item","k1"]`, 'slotCall'],
    ['a slot call marker with a reserved slot name', `i:v:${NONCE}["_",""]`, null],
    ['a slot call marker without a key', `i:v:${NONCE}["item"]`, null],
    ['an upper-case prefix', `I:C:${NONCE}${COMPONENT}`, null],
    ['an upper-case nonce', `i:c:${NONCE.toUpperCase()}${COMPONENT}`, null],
    ['leading whitespace', ` i:c:${NONCE}${COMPONENT}`, null],
    ['a leading newline', `\ni:c:${NONCE}${COMPONENT}`, null],
    ['a nonce that prefixes an accepted one', `i:c:${NONCE.slice(0, -1)}${COMPONENT}`, null],
    ['an accepted nonce with a suffix', `i:c:${NONCE}0${COMPONENT}`, null],
    ['an unknown nonce', `i:c:${OTHER_NONCE}${COMPONENT}`, null],
    ...['propertyIsEnumerable', 'constructor', 'hasOwnProperty', '__proto__', 'valueOf'].map(nonce =>
      [`the nonce ${nonce}`, `i:t:${nonce}["body",false]`, null] as [string, string, null]),
    ['invalid data', `i:c:${NONCE}[1]`, null],
    ['a plain comment', 'comment', null],
  ])('reads %s', (_, data, kind) => {
    expect(decodeMarkerComment(data, sets, undefined)?.kind ?? null).toBe(kind)
  })

  it('binds each marker to the first set of its nonce', () => {
    expect(decodeMarkerComment(`i:s:${NONCE}${SLOT}`, sets, undefined)?.markers).toBe(own)
    expect(decodeMarkerComment(`i:c:${NONCE}${COMPONENT}`, sets, undefined)?.markers).toBe(own)
    expect(decodeMarkerComment(`i:c:${NESTED_NONCE}${COMPONENT}`, sets, undefined)?.markers).toBe(nested)
  })

  it('restricts the markers of a remote island', () => {
    const remote = { chunks: { '/c.vue': '/_nuxt/c.js' } }
    expect(decodeMarkerComment(`i:t:${NONCE}["body",false]`, sets, remote)).toBeNull()
    expect(decodeMarkerComment(`i:c:${NESTED_NONCE}${COMPONENT}`, sets, remote)?.kind).toBe('component')
    expect(decodeMarkerComment(`i:c:${NONCE}[null,"constructor"]`, sets, remote)).toBeNull()
    expect(decodeMarkerComment(`i:c:${NONCE}${COMPONENT}`, sets, {})).toBeNull()
  })
})

function islandContext (): { islands: IslandRenderState } {
  return { islands: { markers: createMarkerSet(createMarkerNonce()), nested: new Set(), chunks: {} } }
}

// Server render of `Root` as the island root, failing on any error the app handler sees.
async function renderIsland (Root: Component, context: { islands?: IslandRenderState } = islandContext()) {
  const errors: unknown[] = []
  const app = createSSRApp({
    render: () => {
      const vnode = h(Root)
      if (context.islands) { context.islands.root = vnode }
      return vnode
    },
  })
  app.config.errorHandler = (error) => { errors.push(error) }
  const html = await renderToString(app, context)
  expect(errors).toEqual([])
  const nonce = context.islands?.markers.nonce
  const match = nonce && html.match(new RegExp(`<!--i:c:${nonce}(.*?)-->`))
  return { html, nonce, tuple: match ? JSON.parse(match[1]!) as unknown[] : undefined, chunks: context.islands?.chunks }
}

// The island root rendering `target` with `slots` through `ssrRenderClientComponent`.
function client (target: Component, props: Record<string, unknown> | null, slots: Record<string, SlotFn> | null, options: Parameters<typeof ssrRenderClientComponent>[4] = { chunk: CHUNK }): Component {
  return defineComponent({
    ssrRender (_ctx: unknown, push: Push, parent: ComponentInternalInstance) {
      // `_: 1` marks the slots as compiled, as the SSR compiler emits them.
      push(ssrRenderClientComponent(target, props, slots && { ...slots, _: 1 } as any, parent, options))
    },
  })
}

function slot (html: string): SlotFn {
  return (_, push) => { push(html) }
}

// Server render of an island response with the given slots, as `<NuxtIsland>` does it.
// Also returns the payload nonces. Instances of one island key in a render share `rebound`.
async function serve (response: Served, slots: Slots, rebound = new Map<string, string>()): Promise<Served> {
  const bound = rebindMarkers(response.html, response, rebound)
  const html = await renderToString(h(defineComponent({
    setup: () => () => renderIslandSlots(bound.html, createMarkerSet(bound.nonce), slots),
  })))
  return { ...bound, html }
}

// An island response rendered in the component around it, as `<NuxtIsland>` does it.
function nestedIsland (html: string, nonce = NONCE, slots: Slots = {}, remote = false): Component {
  return defineComponent({
    setup () {
      const bound = rebindMarkers(html, { nonce }, new Map())
      return () => renderIslandSlots(bound.html, createMarkerSet(bound.nonce), slots, remote)
    },
  })
}

function around (...children: Component[]): Component {
  return defineComponent({ render: () => h('div', children.map(child => h(child))) })
}

// Content of each teleport the page mounts into its body for an island response.
async function servePage (html: string, nonce: string, slots: Slots = {}): Promise<string[]> {
  const context: { teleports?: Record<string, string> } = {}
  await renderToString(createSSRApp({ render: () => renderIslandSlots(html, createMarkerSet(nonce), slots) }), context)
  return [...(context.teleports?.body ?? '').matchAll(/<!--teleport start anchor-->(.*?)<!--teleport anchor-->/gs)].map(match => match[1]!)
}

function hydrate (page: Served): { tree: VNode | undefined, captured: string } {
  const root = parse(page.html)
  return { tree: domToVNode(root, page), captured: outerHTMLOf(root, page.nonce) }
}

// The hydrated tree only decodes the island's own markers.
// So does a second mount from the HTML captured from it.
function expectNoForgery (page: Served): void {
  const { tree, captured } = hydrate(page)
  expectOwnMarkers(tree)
  expectOwnMarkers(htmlToVNode(captured, page))
}

// Slot content carrying forged markers of the island. Each first closes the slot region.
// Cases are remote HTML in place, and `v-html` breaking out of its element or swallowing the page.
function forgeries (nonce: string, kinds = ['i:c', 'i:t', 'i:s']): [string, () => VNode[]][] {
  const forged: Record<string, string> = {
    'i:c': `${component([{ evil: true }, '/evil.vue'], nonce)}<b></b>${componentEnd(nonce)}`,
    'i:t': `${teleport(['body', false, '<img src=x>'], nonce)}<!--teleport start--><!--teleport end-->`,
    'i:s': slotRegion(nonce),
  }
  const escape = `<!--/i:s:${nonce}-->`
  return kinds.flatMap(kind => [
    [`remote HTML (${kind})`, () => [createStaticVNode(escape + forged[kind], 1)]],
    [`v-html (${kind})`, () => [h('span', { innerHTML: `</span>${escape}${forged[kind]}` })]],
    [`v-html swallowing the page (${kind})`, () => [h('span', { innerHTML: `</span>${escape}${forged[kind]}<plaintext>` })]],
  ] as [string, () => VNode[]][])
}

function component (tuple: unknown[], nonce = NONCE): string {
  return `<!--i:c:${nonce}${encodeMarker(tuple)}-->`
}

function componentEnd (nonce = NONCE): string {
  return `<!--/i:c:${nonce}-->`
}

function teleport (tuple: unknown[], nonce = NONCE): string {
  return `<!--i:t:${nonce}${encodeMarker(tuple)}-->`
}

function enabledTeleport (html: string, nonce = NONCE): string {
  return `${teleport(['body', false, html], nonce)}<!--teleport start--><!--teleport end-->`
}

function slotCall (html: string, nonce = NONCE, name = 'default', props: Record<string, unknown> = {}): string {
  return `<!--i:v:${nonce}${encodeMarker([name, slotCallKey(props)])}-->${html}<!--/i:v:${nonce}-->`
}

function slotRegion (nonce = NONCE, tuple: unknown[] = ['default', null, null, '']): string {
  return `<!--i:s:${nonce}${encodeMarker(tuple)}--><!--/i:s:${nonce}-->`
}

function parse (html: string): ChildNode {
  const container = document.createElement('div')
  container.innerHTML = html
  return container.firstChild!
}

function types (vnode: VNode | undefined): unknown[] {
  return (vnode!.children as VNode[]).map(child => child.type)
}

// Markup breaking out of its element may leave the island's own markers unpaired, and so static.
// It never adds one.
function expectOwnMarkers (tree: VNode | undefined, placeholders = 1): void {
  const result = decoded(tree)
  expect(result.chunks.every(chunk => chunk === '/ok.vue')).toBe(true)
  expect(result.teleports).toBe(0)
  expect(result.placeholders).toBeLessThanOrEqual(placeholders)
}

function decoded (tree: VNode | undefined): { chunks: string[], teleports: number, placeholders: number } {
  const vnodes = collect(tree)
  return {
    chunks: vnodes.filter(vnode => vnode.type === Suspense).map(vnode => (vnode.children as { default: () => VNode }).default().props!.data[1]),
    teleports: vnodes.filter(vnode => vnode.type === Teleport).length,
    placeholders: vnodes.filter(vnode => vnode.type === slotPlaceholder).length,
  }
}

// Number of DOM nodes a static tree hydrates.
// It throws on a VNode that hydrates DOM of its own choosing.
function claimedNodes (vnode: VNode): number {
  const children = Array.isArray(vnode.children) ? (vnode.children as VNode[]).reduce((sum, child) => sum + claimedNodes(child), 0) : 0
  if (vnode.type === Static) { return (vnode as VNode & { staticCount: number }).staticCount }
  if (vnode.type === Comment || typeof vnode.type === 'string') { return 1 }
  if (vnode.type === Fragment || vnode.type === Teleport) { return 2 + children }
  throw new Error('Unexpected VNode in the island tree')
}

function collect (tree: VNode | VNode[] | undefined, vnodes: VNode[] = []): VNode[] {
  for (const vnode of [tree ?? []].flat()) {
    vnodes.push(vnode)
    if (Array.isArray(vnode.children)) { collect(vnode.children as VNode[], vnodes) }
  }
  return vnodes
}

describe('teleports of nested islands', () => {
  it.each([1, 2, 3])('mounts the teleport of an island nested in %i islands', async (depth) => {
    let { html, nonce } = { html: `<p>inner</p>${enabledTeleport('<b>hi</b>')}`, nonce: NONCE as string | undefined }
    for (let i = 0; i < depth; i++) { ({ html, nonce } = await renderIsland(around(nestedIsland(html, nonce!)))) }
    expect(await servePage(html, nonce!)).toEqual(['<b>hi</b>'])
    expect(decoded(domToVNode(parse(html), { nonce: nonce! })).teleports).toBe(1)
  })

  it('mounts the teleport of an island in the teleport content of another', async () => {
    const Deep = nestedIsland(`<i>deep</i>${enabledTeleport('<b>deep</b>')}`)
    const Root = defineComponent({
      ssrRender (_ctx: unknown, push: Push, parent: ComponentInternalInstance) {
        push('<div>')
        islandSsrRenderTeleport(push, childPush => childPush(ssrRenderComponent(Deep, null, null, parent) as any), 'body', false, parent)
        push('</div>')
      },
    })
    const teleported = [expect.stringContaining('<i>deep</i>'), '<b>deep</b>']
    const outer = await renderIsland(Root)
    expect(await servePage(outer.html, outer.nonce!)).toEqual(teleported)
    const page = await renderIsland(around(nestedIsland(outer.html, outer.nonce!)))
    expect(await servePage(page.html, page.nonce!)).toEqual(teleported)
  })

  it('mounts each teleport of two instances of one island', async () => {
    const Inner = nestedIsland(`<p>inner</p>${enabledTeleport('<b>hi</b>')}`)
    const { html, nonce } = await renderIsland(around(Inner, Inner))
    expect(await servePage(html, nonce!)).toEqual(['<b>hi</b>', '<b>hi</b>'])
  })

  it('fills the slots in the teleport content up to the placeholder limit', async () => {
    const content = slotRegion().repeat(MAX_SLOT_PLACEHOLDERS + 1)
    const { html, nonce } = await renderIsland(around(nestedIsland(enabledTeleport(content), NONCE, { default: () => [h('b', 'slot')] })))
    const [teleported] = await servePage(html, nonce!)
    expect(teleported!.split('<b>slot</b>')).toHaveLength(MAX_SLOT_PLACEHOLDERS + 1)
  })

  it('applies the slot scope ids of a fallback to slot content in its teleport', async () => {
    const html = slotRegion(NONCE, ['missing', null, 'data-v-inner-s data-v-wrap-s', enabledTeleport(slotRegion())])
    const slots = { default: () => [h('b', 'slot')] }
    const content = [expect.stringContaining('<b data-v-inner-s data-v-wrap-s>slot</b>')]
    expect(await servePage(html, NONCE, slots)).toEqual(content)
    const outer = await renderIsland(around(nestedIsland(html, NONCE, slots)))
    expect(await servePage(outer.html, outer.nonce!)).toEqual(content)
  })

  it('leaves a disabled teleport in place', async () => {
    const { html, nonce } = await renderIsland(around(nestedIsland(`${teleport(['body', true])}<!--teleport start--><b>hi</b><!--teleport end-->`)))
    expect(html).toContain('<!--teleport start--><b>hi</b><!--teleport end-->')
    expect(await servePage(html, nonce!)).toEqual([])
  })

  it('ignores the teleports of a remote island', async () => {
    const { html, nonce } = await renderIsland(around(nestedIsland(`${slotRegion()}${enabledTeleport('<b>hi</b>')}`, NONCE, {}, true)))
    expect(html).not.toContain(`i:t:${nonce}`)
    expect(await servePage(html, nonce!)).toEqual([])
  })

  it('ignores a marker that slot content forges with the public nonce of the nested island', async () => {
    const slots = { default: () => [createStaticVNode(enabledTeleport('<img src=x>'), 1)] }
    const { html, nonce } = await renderIsland(around(nestedIsland(`${slotRegion()}${enabledTeleport('<b>hi</b>')}`, NONCE, slots)))
    expect(await servePage(html, nonce!)).toEqual(['<b>hi</b>'])
  })

  it('leaves the teleport of an island in a client component\'s template to the client', async () => {
    const { html, nonce, tuple } = await renderIsland(client(around(nestedIsland(enabledTeleport('<b>hi</b>'))), null, null))
    expect(tuple).toBeDefined()
    expect(html).not.toContain(`i:t:${nonce}`)
    expect(await servePage(html, nonce!)).toEqual([])
  })
})

describe('scoped slots, teleports, markerProps, scopeId, and staticIslandOf regressions', () => {
  const markers = createMarkerSet(NONCE)

  it('accepts leading-space and space-separated slot scope ids and splits them onto slotScopeIds', async () => {
    const html = `<div>${slotRegion(NONCE, ['default', null, ' data-v-wrap-s', ''])}${slotRegion(NONCE, ['named', null, 'data-v-island-s data-v-wrap-s', ''])}</div>`
    const found = [...findSlotMarkers(html, markers)]
    expect(found).toHaveLength(2)

    const ssr = await renderToString(createSSRApp({
      render: () => renderIslandSlots(html, markers, {
        default: () => [h('span', 'one')],
        named: () => [h('b', 'two')],
      }),
    }))
    expect(ssr).toContain('<span data-v-wrap-s>one</span>')
    expect(ssr).toContain('<b data-v-island-s data-v-wrap-s>two</b>')
  })

  it('defers enabled teleport registration from ssrRenderTeleport until the local host renders the island', async () => {
    const islandCtx: { islands: IslandRenderState, teleports?: Record<string, string> } = {
      islands: { markers, nested: new Set(), chunks: {} },
    }
    const Root = defineComponent({
      ssrRender (_ctx: unknown, push: (item: unknown) => void, parent: ComponentInternalInstance) {
        push('<div>')
        islandSsrRenderTeleport(push, childPush => childPush('<p>Modal</p>'), 'body', false, parent)
        push('</div>')
      },
    })
    const html = await renderToString(createSSRApp(Root), islandCtx)
    expect(islandCtx.teleports?.body).toBeUndefined()

    const localCtx: { teleports?: Record<string, string> } = {}
    await renderToString(createSSRApp({
      render: () => renderIslandSlots(html, markers, {}, false),
    }), localCtx)
    expect(localCtx.teleports?.body?.match(/<p>Modal<\/p>/g)).toHaveLength(1)

    const remoteCtx: { teleports?: Record<string, string> } = {}
    await renderToString(createSSRApp({
      render: () => renderIslandSlots(html, markers, {}, true),
    }), remoteCtx)
    expect(remoteCtx.teleports?.body).toBeUndefined()
  })

  it('strips non-JSON-serializable values in markerProps without crashing encodeMarker', () => {
    const circular: Record<string, unknown> = { a: 1 }
    circular.self = circular
    const result = markerProps({
      ok: 'yes',
      count: 42,
      big: 10n,
      sym: Symbol('x'),
      fn: () => {},
      onClick: () => {},
      circ: circular,
      nested: { x: [1, 2] },
    })
    expect(result).toEqual({ ok: 'yes', count: 42, nested: { x: [1, 2] } })
    expect(() => encodeMarker([result, '/c.vue', 'default'])).not.toThrow()
  })

  it('handles self-closing and multiline root tags in withIslandScopeId and strips them in stripIslandScopeId', () => {
    expect(withIslandScopeId('<br/>', 'data-v-abc')).toBe('<br data-v-abc/>')
    expect(withIslandScopeId('<div\nclass="a b">hi</div>', 'data-v-abc')).toBe('<div data-v-abc\nclass="a b">hi</div>')
    expect(stripIslandScopeId('<div data-v-abc="" class="x">hi</div>', 'data-v-abc')).toBe('<div class="x">hi</div>')
    expect(stripIslandScopeId('<div data-v-abc class="x">hi</div>', 'data-v-abc')).toBe('<div class="x">hi</div>')
    expect(stripIslandScopeId('<div data-v-abc="" data-v-abc-s="">hi</div>', 'data-v-abc')).toBe('<div data-v-abc-s="">hi</div>')
    expect(stripIslandScopeId('<div title="a > b" data-x=\'c > d\' data-v-abc="">hi</div>', 'data-v-abc')).toBe('<div title="a > b" data-x=\'c > d\'>hi</div>')
  })

  it('hydrates static fragment roots and removes both anchors on unmount', () => {
    const container = document.createElement('div')
    container.innerHTML = '<!--[--><span>a</span><span>b</span><!--]-->'
    const originalSpans = [...container.querySelectorAll('span')]
    const result = staticIslandOf(container.firstChild!)
    expect(result).toBeDefined()
    expect(result!.html).toBe('<span>a</span><span>b</span>')
    const warnings: string[] = []
    const app = createSSRApp({ render: () => result!.vnode })
    app.config.warnHandler = message => warnings.push(message)
    try {
      app.mount(container)
      expect(warnings).toEqual([])
      expect(container.querySelectorAll('span')[0]).toBe(originalSpans[0])
      expect(container.querySelectorAll('span')[1]).toBe(originalSpans[1])
    } finally {
      app.unmount()
    }
    expect(container.childNodes.length).toBe(0)
  })

  it('rejects prototype export names and accepts valid scope ids on component markers', () => {
    expect(isComponentMarker([null, '/c.vue', '__proto__'])).toBe(false)
    expect(isComponentMarker([null, '/c.vue', 'constructor'])).toBe(false)
    expect(isComponentMarker([null, '/c.vue', 'default', {}, 0, 'data-v-123 data-v-456-s'])).toBe(true)
    expect(isComponentMarker([null, '/c.vue', 'default', {}, 0, 'bad scope'])).toBe(false)
  })
})
