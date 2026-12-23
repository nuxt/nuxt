import { compileTemplate } from '@vue/compiler-sfc'
import { describe, expect, it, vi } from 'vitest'
import * as vue from 'vue'
import type { Component, ComponentInternalInstance, Slots } from 'vue'
import * as vueServerRenderer from 'vue/server-renderer'
import { ssrSlotFallbackTransform } from '../src/islands-v2/plugins/compiler/ssr-slot-fallback'
import { ssrVNodeBranchTransform } from '../src/islands-v2/plugins/compiler/ssr-vnode-branch'
import * as islandSlot from '../src/islands-v2/runtime/ssr/slot'
import * as islandTeleport from '../src/islands-v2/runtime/ssr/teleport'
import { createMarkerNonce, createMarkerSet, rebindMarkers } from '../src/islands-v2/runtime/utils/markers'
import { renderIslandSlots } from '../src/islands-v2/runtime/utils/render-island-slots'

// The real loader imports the build-generated `#islands-v2-manifest`.
vi.mock('#islands-v2-manifest', () => ({ chunkPaths: {} }))

const { createSSRApp, createStaticVNode, defineComponent, h, renderSlot } = vue
const { renderToString, ssrRenderSlot } = vueServerRenderer
const NONCE = 'a1b2c3d4e5f60718'
const SCOPE_ID = 'data-v-outer'
const CHILD_SCOPE_ID = 'data-v-child'

const PushChild = defineComponent({
  ssrRender (_ctx: unknown, push: any, parent: ComponentInternalInstance) {
    ssrRenderSlot(parent.slots as any, 'default', { label: 'child' }, null as any, push, parent, `${CHILD_SCOPE_ID}-s`)
  },
})
const VNodeChild = defineComponent({
  render () { return renderSlot(this.$slots, 'default', { label: 'child' }) },
})
Object.assign(VNodeChild, { __scopeId: CHILD_SCOPE_ID })

describe('slot content rendered from its vnode branch', () => {
  const templates = [
    '<Child><slot /></Child>',
    '<Child>before <slot name="a"><b>fallback</b></slot> after</Child>',
    '<Child v-slot="{ label }"><slot name="a" :label="label" :list="[1]" @click="() => {}" /></Child>',
    '<Child><slot v-if="true" name="a" /><slot v-else name="b" /><slot v-for="i in 2" :key="i" :i="i"><b>{{ i }}</b></slot></Child>',
    '<Child><Child><slot><Child><slot name="a">fallback</slot></Child></slot></Child></Child>',
    '<Child><Teleport to="body"><b>teleported</b> <slot>fallback</slot></Teleport></Child>',
    '<Child><Teleport v-if="true" :to="`#a`" :disabled="false">text</Teleport><Teleport v-for="i in 2" to="body"><b>{{ i }}</b></Teleport></Child>',
    '<Child><Teleport to="body">{{ null }}{{ 1 }}</Teleport><Teleport to="body"><!-- comment --><template v-if="true">{{ 0 }}</template></Teleport></Child>',
    '<Child><Teleport to="body" disabled><b>teleported</b></Teleport></Child>',
  ]

  it.each(templates.flatMap(template => [[template, true], [template, false]] as const))('writes the same markers as the push branch for `%s` with slotted styles: %s', async (template, slotted) => {
    const [pushed, vnodes] = await Promise.all([PushChild, VNodeChild].map(Child => renderIsland(compile(template, { Child }, slotted))))
    expect(pushed!.html).toMatch(/<!--i:[st]:NONCE/)
    expect(vnodes).toEqual(pushed)
  })

  it.each(templates)('renders `%s` as Vue does outside an island', async (template) => {
    const slots = { default: () => [h('i', 'page')] }
    const [island, plain] = await Promise.all([true, false].map(async (transform) => {
      const context: Record<string, any> = {}
      const html = await renderToString(createSSRApp({ render: () => h(compile(template, { Child: VNodeChild }, true, transform), null, slots) }), context)
      return { html, teleports: context.teleports }
    }))
    expect(island).toEqual(plain)
  })

  it.each(['<slot>fallback</slot>', '<Teleport to="body"><b>teleported</b></Teleport>'])('keeps the attributes of a component out of `%s` as its root', async (content) => {
    const Child = defineComponent({
      render () { return (this.$slots.default!() as unknown[])[0] },
    })
    Object.assign(Child, { __scopeId: CHILD_SCOPE_ID })
    const [withAttrs, withoutAttrs] = await Promise.all([' class="a" id="b"', ''].map(attrs => renderIsland(compile(`<Child${attrs}>${content}</Child>`, { Child }))))
    expect(withAttrs!.html).toContain(SCOPE_ID)
    expect(withAttrs).toEqual(withoutAttrs)
  })

  it('renders nothing for a teleport without a valid target', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    const { html } = await renderIsland(compile('<Child><Teleport :to="undefined"><b>teleported</b></Teleport></Child>', { Child: VNodeChild }))
    expect(html).not.toContain('teleported')
    expect(warn.mock.calls.map(call => String(call[0]))).toEqual([expect.stringContaining('Teleport is missing target prop')])
    warn.mockRestore()
  })
})

describe('slots forwarded into a nested island', () => {
  const inner = (fallback: string) => `<p>${slotMarker('default', fallback)}</p>`

  it.each([
    ['<Child><slot /></Child>', 'inner'],
    ['<Child><slot>outer</slot></Child>', 'outer'],
    ['<Child><slot v-if="true" /></Child>', 'inner'],
    ['<Child><slot v-if="false" /></Child>', 'inner'],
    ['<Child><template v-if="true"><!-- comment --><slot /></template></Child>', 'inner'],
    ['<Child><slot><!-- comment --></slot></Child>', 'inner'],
    ['<Child><slot><b v-if="false" /></slot></Child>', 'inner'],
    ['<Child><slot><slot name="other" /></slot></Child>', 'inner'],
    ['<Child><slot><slot name="other">outer</slot></slot></Child>', 'outer'],
    ['<Child><template v-for="i in 0"><b /></template><slot /></Child>', 'inner'],
    ['<Child><slot :name="undefined">outer</slot></Child>', 'outer'],
    ['<Child><slot :name="1">outer</slot></Child>', 'outer'],
    ['<Child>text <slot /></Child>', 'text'],
  ])('renders the fallback for `%s` when the page passes nothing', async (template, expected) => {
    const page = await renderPage(template, inner('inner'), {})
    expect(page.replace(/<!--.*?-->/g, '')).toBe(`<p>${expected}${expected === 'text' ? ' ' : ''}</p>`)
  })

  it('fills a forwarded slot with a number as its name', async () => {
    const page = await renderPage('<Child><slot :name="1">outer</slot></Child>', inner('inner'), { 1: () => [h('b', 'page')] })
    expect(page.replace(/<!--.*?-->/g, '')).toBe('<p><b>page</b></p>')
  })

  it('fills each placeholder of the nested island with the page\'s slot', async () => {
    const page = await renderPage('<Child><slot>outer</slot></Child>', `${inner('inner')}${inner('inner')}`, { default: () => [h('b', 'page')] })
    expect(page.replace(/<!--.*?-->/g, '')).toBe('<p><b>page</b></p><p><b>page</b></p>')
  })

  it.each([
    ['local', 'HTML', false],
    ['remote', 'HTML', true],
    ['local', 'fallback', false],
    ['remote', 'fallback', true],
  ])('ignores a placeholder for a page slot in the %s nested island\'s %s', async (_, place, remote) => {
    const other = slotMarker('other', 'nested')
    const html = place === 'HTML' ? `${inner('inner')}${other}` : inner(`inner${other}`)
    const page = await renderPage('<Child><slot /></Child>', html, { other: () => [h('b', 'page')] }, remote)
    expect(page).toContain('inner')
    expect(page).not.toContain('<b>page</b>')
  })

  it('leaves a marker in the page\'s slot content alone', async () => {
    const forged = slotMarker('default', 'forged')
    const page = await renderPage('<Child><slot /></Child>', inner('inner'), { default: () => [createStaticVNode(`<i>page</i>${forged}`, 1)] })
    expect(page.split('<i>page</i>')).toHaveLength(2)
    expect(page).toContain(forged)
  })

  // Renders `template` as an island around a nested island with the HTML `inner`, then on the page.
  async function renderPage (template: string, inner: string, slots: Slots, remote = false): Promise<string> {
    const Child = defineComponent({
      setup (_, { slots }) {
        const bound = rebindMarkers(inner, { nonce: NONCE }, new Map())
        return () => renderIslandSlots(bound.html, createMarkerSet(bound.nonce), slots, remote)
      },
    })
    const { html } = await renderIsland(compile(template, { Child }, false), NONCE)
    return renderToString(createSSRApp({ render: () => renderIslandSlots(html, createMarkerSet(NONCE), slots) }))
  }
})

function slotMarker (name: string, fallback: string): string {
  return `<!--i:s:${NONCE}${JSON.stringify([name, null, null, fallback])}--><!--/i:s:${NONCE}-->`
}

async function renderIsland (Root: Component, nonce = createMarkerNonce()) {
  const islands: Record<string, any> = { markers: createMarkerSet(nonce), nested: new Set(), chunks: {} }
  const context: Record<string, any> = { islands }
  const html = await renderToString(createSSRApp({ render: () => (islands.root = h(Root)) }), context)
  return { html: nonce === NONCE ? html : html.replaceAll(nonce, 'NONCE'), teleports: context.teleports }
}

function compile (template: string, components: Record<string, Component>, slotted = true, transform = true): Component {
  const { code, errors } = compileTemplate({
    id: SCOPE_ID,
    filename: '/app/components/Outer.server.vue',
    source: template,
    ssr: true,
    scoped: true,
    slotted,
    ssrCssVars: [],
    compilerOptions: { comments: true, nodeTransforms: transform ? [ssrSlotFallbackTransform, ssrVNodeBranchTransform] : [] },
  })
  expect(errors).toEqual([])
  const modules: Record<string, unknown> = {
    vue,
    'vue/server-renderer': transform ? { ...vueServerRenderer, ...islandSlot, ...islandTeleport } : vueServerRenderer,
    '#islands-v2/ssr/slot': islandSlot,
    '#islands-v2/ssr/teleport': islandTeleport,
  }
  const body = code
    .replace(/^import \{(.*)\} from ["'](.*)["']$/gm, (_, names: string, path: string) => `const {${names.replaceAll(' as ', ': ')}} = modules[${JSON.stringify(path)}]`)
    .replace('export function', 'return function')

  const ssrRender = new Function('modules', body)(modules)
  return Object.assign(defineComponent({ components, ssrRender }), { __scopeId: SCOPE_ID })
}
