// @vitest-environment node
import { describe, expect, it } from 'vitest'
import { createSSRApp, createVNode, defineComponent, h } from 'vue'
import type { Component } from 'vue'
import { renderToString } from 'vue/server-renderer'

import { pickDeclaredIslandProps } from '../src/app/island-props.ts'

const REQUEST_PROPS = {
  'msg': 'hi',
  'id': 'evil',
  'class': { injected: true },
  'style': { color: 'red' },
  'href': '//evil.test',
  'data-x': '1',
  'onclick': 'alert(1)',
  'innerHTML': '<img src=x onerror=alert(1)>',
  'key': 'k',
  'ref': 'r',
}

const Declared = defineComponent({
  props: { msg: String },
  setup: props => () => h('div', { class: 'root' }, props.msg),
})

const ArrayProps = defineComponent({
  props: ['msg'],
  setup: props => () => h('div', { class: 'root' }, props.msg as string),
})

const NoProps = defineComponent({
  setup: () => () => h('div', { class: 'root' }, 'static'),
})

const NoInherit = defineComponent({
  props: { msg: String },
  inheritAttrs: false,
  setup: props => () => h('div', { class: 'root' }, props.msg),
})

// Mirrors how the island renderer mounts the requested island.
function render (component: Component, props: Record<string, unknown>) {
  return renderToString(createSSRApp(() => createVNode(component, props)))
}

describe('pickDeclaredIslandProps', () => {
  it('lets undeclared request props reach the root as attributes when not applied', async () => {
    const html = await render(Declared, REQUEST_PROPS)
    expect(html).toContain('id="evil"')
    expect(html).toContain('onclick="alert(1)"')
    expect(html).toContain('<img src=x onerror=alert(1)>')
  })

  it('passes only the props the island declares', async () => {
    expect(pickDeclaredIslandProps(REQUEST_PROPS, Declared)).toEqual({ msg: 'hi' })
    expect(await render(Declared, pickDeclaredIslandProps(REQUEST_PROPS, Declared))).toBe('<div class="root">hi</div>')
  })

  it.each([
    ['in array form', async () => {
      expect(await render(ArrayProps, pickDeclaredIslandProps(REQUEST_PROPS, ArrayProps))).toBe('<div class="root">hi</div>')
    }],
    ['in kebab case or camel case', () => {
      const component = { props: { 'itemCount': Number, 'max-size': Number } }
      expect(pickDeclaredIslandProps({ 'item-count': 1, 'maxSize': 2, 'other': 3 }, component)).toEqual({ 'item-count': 1, 'maxSize': 2 })
    }],
    ['through extends, mixins and class components', () => {
      const component = { extends: { props: ['base'] }, mixins: [{ props: { mixed: String } }], props: ['own'] }
      expect(pickDeclaredIslandProps({ base: 1, mixed: 2, own: 3, id: 'x' }, component)).toEqual({ base: 1, mixed: 2, own: 3 })
      expect(pickDeclaredIslandProps({ msg: 'hi', id: 'x' }, { __vccOpts: { props: ['msg'] } } as any)).toEqual({ msg: 'hi' })
    }],
  ])('passes the props declared %s', async (_, check) => {
    await check()
  })

  it('renders islands without a props option or with `inheritAttrs: false`', async () => {
    expect(pickDeclaredIslandProps(REQUEST_PROPS, NoProps)).toEqual({})
    expect(await render(NoProps, pickDeclaredIslandProps(REQUEST_PROPS, NoProps))).toBe('<div class="root">static</div>')
    expect(await render(NoInherit, pickDeclaredIslandProps(REQUEST_PROPS, NoInherit))).toBe('<div class="root">hi</div>')
  })

  it('ignores inherited keys', () => {
    expect(pickDeclaredIslandProps({ constructor: 'x', toString: 'y' }, Declared)).toEqual({})
  })
})
