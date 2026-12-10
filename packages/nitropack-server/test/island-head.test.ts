import { describe, expect, it } from 'vitest'
import { computed, createSSRApp, h, ref } from 'vue'
import { renderToString } from 'vue/server-renderer'
import { useHead, useHeadSafe, useSeoMeta } from '@unhead/vue'
import { TemplateParamsPlugin } from '@unhead/vue/plugins'
import { createHead } from '@unhead/vue/server'
import type { UseHeadInput, UseHeadSafeInput } from '@unhead/vue/types'

import { mergeIslandHead } from '../src/runtime/utils/island-head'

const pageHead: UseHeadInput = {
  title: 'Page',
  titleTemplate: '%s %separator %site',
  templateParams: { separator: '-', site: 'Site' },
  base: { href: '/page/' },
  htmlAttrs: { class: 'page', lang: 'fr' },
  bodyAttrs: { class: 'page' },
  meta: [{ name: 'description', content: 'Page' }],
  link: [{ rel: 'icon', href: '/page.ico' }],
}

const cases: Record<string, () => void> = {
  'entries that resolve to no input': () => {
    useHead(() => null)
    useHead(computed(() => undefined))
    useHeadSafe(() => null)
  },
  'collections that resolve to no tags': () => {
    useHead({ link: [{ rel: 'icon', href: '/icon.ico' }], meta: [{ name: 'description', content: 'Island' }] })
    useHead({ link: undefined, meta: () => null })
    useHead({ link: computed(() => false) })
  },
  'a title that resolves to undefined': () => {
    useHead({ title: 'Island' })
    useHead({ title: () => undefined })
  },
  'a cleared title': () => {
    useHead({ title: 'Island' })
    useHead({ title: null })
  },
  'title templates and template params': () => {
    useHead({ title: 'Island %separator %site', templateParams: { site: 'Island' } })
    useHead({ titleTemplate: '%s | Island', templateParams: { separator: '|' } })
  },
  'html and body attributes': () => {
    useHead({ htmlAttrs: { class: 'a' }, bodyAttrs: { class: 'a', style: { color: 'red' } } })
    useHead({ htmlAttrs: { lang: 'en' }, bodyAttrs: { class: ['b', 'c'], style: 'margin:0' } })
    useHead({ htmlAttrs: undefined, bodyAttrs: undefined })
  },
  'style values that contain a semicolon': () => {
    useHead({ bodyAttrs: { style: { 'background-image': 'url("data:image/svg+xml;base64,PHN2Zy8+")' } } })
  },
  'deduplicated tags': () => {
    useHead({ meta: [{ name: 'description', content: 'A' }], link: [{ key: 'preload', rel: 'preload', as: 'script', href: '/a.js' }] })
    useHead({ meta: [{ name: 'description', content: 'B' }], link: [{ key: 'preload', rel: 'preload', as: 'script', href: '/b.js' }] })
  },
  'tag options': () => {
    useHead({ link: [{ rel: 'stylesheet', href: '/b.css' }] })
    useHead({ link: ref([{ rel: 'stylesheet', href: '/a.css' }]) }, { tagPriority: 'critical' })
    useHead({ script: [{ src: '/a.js', async: true, tagPosition: 'bodyClose' }, { innerHTML: 'console.log("</script>")' }] })
  },
  'useSeoMeta': () => {
    useSeoMeta({ description: 'Island', ogImage: '/island.png' })
  },
  'useHeadSafe': () => {
    useHead({ meta: [{ name: 'trusted', content: 'trusted' }] })
    useHeadSafe({
      title: 'Safe',
      titleTemplate: '%s | Unsafe',
      templateParams: { site: 'Unsafe' },
      base: { href: 'https://example.com/' },
      htmlAttrs: { lang: 'de', onclick: 'run()' },
      bodyAttrs: { class: 'safe', onload: 'run()' },
      meta: [{ name: 'safe', content: 'safe' }],
      link: [{ rel: 'stylesheet', href: 'javascript:run()' }, { rel: 'icon', href: '/safe.ico' }],
      script: [{ textContent: 'run()' }, { type: 'application/ld+json', textContent: { name: '</script>' } }],
    } as UseHeadSafeInput)
  },
}

describe('mergeIslandHead', () => {
  for (const [name, setup] of Object.entries(cases)) {
    it(`should render ${name} as the page head does`, async () => {
      for (const page of [undefined, pageHead]) {
        const expected = await renderPageHead(() => {
          if (page) { useHead(page) }
          setup()
        })

        const islandHead = JSON.parse(JSON.stringify(mergeIslandHead(await renderIslandHead(setup))))
        const actual = await renderPageHead(() => {
          if (page) { useHead(page) }
          useHead(islandHead)
        })

        expect(actual).toEqual(expected)
      }
    })
  }

  it('should keep the priority of the island title', async () => {
    const islandHead = JSON.parse(JSON.stringify(mergeIslandHead(await renderIslandHead(() => {
      useHead({ title: 'Island' }, { tagPriority: -10 })
    }))))
    const actual = await renderPageHead(() => {
      useHead({ title: 'Page' }, { tagPriority: -5 })
      useHead(islandHead)
    })

    expect(actual.headTags).toBe('<title>Island</title>')
  })

  it('should drop input that useHeadSafe does not allow', async () => {
    const head = mergeIslandHead(await renderIslandHead(() => {
      useHeadSafe({
        titleTemplate: '%s | Unsafe',
        htmlAttrs: { lang: 'en', onclick: 'run()' },
        bodyAttrs: { class: 'page', onload: 'run()' },
        base: { href: 'https://example.com/' },
        link: [{ rel: 'stylesheet', href: 'javascript:run()' }, { rel: 'preload', href: '/asset.js' }],
        script: [{ textContent: 'run()' }, { src: 'https://example.com/run.js' }],
        style: [{ textContent: 'body { color: red }' }],
        noscript: [{ textContent: '<img src="x" onerror="run()">' }],
      } as UseHeadSafeInput)
    }))

    expect(head).toEqual({
      htmlAttrs: { lang: 'en' },
      bodyAttrs: { class: 'page' },
    })
  })

  it('should merge entries without mutating their input', () => {
    const sharedMeta = [{ name: 'theme-color', content: '#00dc82' }]
    const islandHead = createHead({ disableDefaults: true })
    islandHead.push({ meta: sharedMeta })
    islandHead.push({ meta: [{ name: 'csrf-token', content: 'secret' }] })
    const head = mergeIslandHead(islandHead)

    expect(head.meta).toEqual([
      { name: 'theme-color', content: '#00dc82' },
      { name: 'csrf-token', content: 'secret' },
    ])
    expect(sharedMeta).toEqual([{ name: 'theme-color', content: '#00dc82' }])
  })
})

async function renderIslandHead (setup: () => void) {
  const head = createHead({ disableDefaults: true })
  const app = createSSRApp({ setup: () => { setup(); return () => h('div') } })
  app.use(head)
  await renderToString(app)
  return head
}

async function renderPageHead (setup: () => void) {
  const head = createHead({ disableDefaults: true, plugins: [TemplateParamsPlugin] })
  const app = createSSRApp({ setup: () => { setup(); return () => h('div') } })
  app.use(head)
  await renderToString(app)
  return head.render()
}
