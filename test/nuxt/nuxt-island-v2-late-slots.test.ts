import { afterEach, describe, expect, it, vi } from 'vitest'
import { Suspense, createApp, h, shallowRef } from 'vue'
import type { Slot } from 'vue'

import NuxtIsland from '../../packages/nuxt/src/islands-v2/runtime/nuxt-island'
import { encodeMarker } from '../../packages/nuxt/src/islands-v2/runtime/utils/markers'
import { MAX_SLOT_PLACEHOLDERS } from '../../packages/nuxt/src/islands-v2/runtime/utils/render-slots'

vi.mock('../../packages/nuxt/src/islands-v2/runtime/loader', async () => {
  const { defineComponent, h } = await import('vue')
  return { default: defineComponent({ inheritAttrs: false, setup: () => () => h('span', 'client') }) }
})

const NONCE = 'ffffffffffffffffffffffff'

let mounted: ReturnType<typeof createApp> | undefined

afterEach(() => {
  mounted?.unmount()
  mounted = undefined
  vi.unstubAllGlobals()
  useNuxtApp().payload.data = {}
  document.body.innerHTML = ''
})

function placeholder (name: string, fallback = `<i>${name} fallback</i>`): string {
  return `<!--i:s:${NONCE}${encodeMarker([name, null, null, fallback])}--><!--/i:s:${NONCE}-->`
}

function bold (text: string): Slot {
  return () => [h('b', text)]
}

async function mountIsland (html: string, initial: Record<string, Slot> = {}) {
  const nuxtApp = useNuxtApp()
  const fetch = vi.fn(() => Promise.resolve(Response.json({ html: `<div class="island">${html}</div>`, nonce: NONCE })))
  vi.stubGlobal('fetch', fetch)
  const container = document.createElement('div')
  document.body.append(container)
  const slots = shallowRef(initial)
  const app = createApp({ render: () => h(Suspense, null, { default: () => h(NuxtIsland, { name: 'Late' }, slots.value) }) })
  Object.assign(app._context.provides, nuxtApp.vueApp._context.provides)
  Object.assign(app, { $nuxt: nuxtApp })
  mounted = app
  app.mount(container)
  await vi.waitFor(() => expect(container.querySelector('.island')).toBeTruthy())
  return { container, fetch, slots, text: () => container.querySelector('.island')!.textContent }
}

describe('islands v2 slots changed after mount', () => {
  it('renders added slots, and the fallback of removed ones, without a request', async () => {
    const { fetch, slots, text } = await mountIsland(`${placeholder('first')}|${placeholder('second')}`)
    expect(text()).toBe('first fallback|second fallback')

    slots.value = { second: bold('page second') }
    await vi.waitFor(() => expect(text()).toBe('first fallback|page second'))
    slots.value = { first: bold('page first') }
    await vi.waitFor(() => expect(text()).toBe('page first|second fallback'))
    slots.value = {}
    await vi.waitFor(() => expect(text()).toBe('first fallback|second fallback'))
    expect(fetch).toHaveBeenCalledTimes(1)
  })

  it('renders the new content of a replaced slot', async () => {
    const { slots, text } = await mountIsland(placeholder('first'))
    slots.value = { first: bold('one') }
    await vi.waitFor(() => expect(text()).toBe('one'))
    slots.value = { first: bold('two') }
    await vi.waitFor(() => expect(text()).toBe('two'))
  })

  it('fills no more placeholders than an island may have, however often the slot changes', async () => {
    vi.spyOn(console, 'warn').mockImplementation(() => {})
    const { container, slots } = await mountIsland(placeholder('first').repeat(MAX_SLOT_PLACEHOLDERS + 2))
    for (const text of ['one', 'two']) {
      slots.value = { first: bold(text) }
      await vi.waitFor(() => expect(container.querySelector('b')?.textContent).toBe(text))
      expect(container.querySelectorAll('b')).toHaveLength(MAX_SLOT_PLACEHOLDERS)
      slots.value = {}
      await vi.waitFor(() => expect(container.querySelector('b')).toBeNull())
    }
    vi.restoreAllMocks()
  })

  it('fills a slot nested in the fallback of a removed slot', async () => {
    const inner = bold('page inner')
    const all = { outer: bold('page outer'), inner }
    const { slots, text } = await mountIsland(placeholder('outer', `<p>static</p>${placeholder('inner')}`), all)
    for (let round = 0; round < 2; round++) {
      expect(text()).toBe('page outer')
      slots.value = { inner }
      await vi.waitFor(() => expect(text()).toBe('staticpage inner'))
      slots.value = all
      await vi.waitFor(() => expect(text()).toBe('page outer'))
    }
  })

  it('fills no slot nested in the fallback of an added slot that renders nothing', async () => {
    const inner = bold('page inner')
    const { slots, text } = await mountIsland(placeholder('outer', `<p>static</p>${placeholder('inner')}`))
    for (let round = 0; round < 2; round++) {
      slots.value = { inner }
      await vi.waitFor(() => expect(text()).toBe('staticpage inner'))
      slots.value = { outer: () => [], inner }
      await vi.waitFor(() => expect(text()).toBe('staticinner fallback'))
    }
  })

  it('keeps the DOM around a slot that changes', async () => {
    const { container, slots, text } = await mountIsland(`<p>static</p>${placeholder('first')}|${placeholder('second')}`)
    const first = bold('page first')
    slots.value = { first }
    await vi.waitFor(() => expect(text()).toContain('page first'))
    const [paragraph, content] = ['p', 'b'].map(selector => container.querySelector(selector))

    slots.value = { first, second: bold('page second') }
    await vi.waitFor(() => expect(text()).toContain('page second'))
    expect(container.querySelector('p')).toBe(paragraph)
    expect(container.querySelector('b')).toBe(content)
  })
})
