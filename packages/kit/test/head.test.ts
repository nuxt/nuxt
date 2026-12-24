import { describe, expect, expectTypeOf, it } from 'vitest'
import type { Nuxt } from '@nuxt/schema'

import { runWithNuxtContext } from '../src/context.ts'
import { setGlobalHead } from '../src/head.ts'
import type { SetGlobalHeadOptions } from '../src/head.ts'
import { getServerAppHead } from '../src/internal/head.ts'

function createNuxt (options: Record<string, unknown> = {}): Nuxt {
  return {
    options: {
      app: { head: { title: 'app', script: [{ src: '/shared.js' }] } },
      _serverHead: {},
      ...options,
    },
  } as unknown as Nuxt
}

describe('setGlobalHead', () => {
  it('adds to `app.head` by default', () => {
    const nuxt = createNuxt()
    runWithNuxtContext(nuxt, () => setGlobalHead({ script: [{ src: '/a.js' }] }))

    expect(nuxt.options.app.head.script).toEqual([{ src: '/a.js' }, { src: '/shared.js' }])
    expect(nuxt.options._serverHead).toEqual({})
  })

  it('keeps tags added with `mode: \'server\'` out of `app.head`', () => {
    const nuxt = createNuxt()
    runWithNuxtContext(nuxt, () => {
      setGlobalHead({ script: [{ innerHTML: 'a()' }], meta: [{ name: 'a', content: 'b' }] }, { mode: 'server' })
      setGlobalHead({ script: [{ innerHTML: 'b()' }] }, { mode: 'server' })
    })

    expect(nuxt.options.app.head).toEqual({ title: 'app', script: [{ src: '/shared.js' }] })
    expect(nuxt.options._serverHead).toEqual({
      script: [{ innerHTML: 'b()' }, { innerHTML: 'a()' }],
      meta: [{ name: 'a', content: 'b' }],
    })
  })

  it('only accepts tags unless the mode is known to be `all`', () => {
    expectTypeOf(() => {
      setGlobalHead({ title: 'a', htmlAttrs: { lang: 'en' } })
      setGlobalHead({ title: 'a' }, { mode: 'all' })
      // @ts-expect-error `title` is not rendered with `mode: 'server'`
      setGlobalHead({ title: 'a' }, { mode: 'server' })
      // @ts-expect-error `htmlAttrs` is not rendered with `mode: 'server'`
      setGlobalHead({ htmlAttrs: { lang: 'en' } }, { mode: 'server' })
      // @ts-expect-error the mode may be `server`
      setGlobalHead({ title: 'a' }, {} as SetGlobalHeadOptions)
      setGlobalHead({ meta: [] }, {} as SetGlobalHeadOptions)
    }).toBeFunction()
  })

  it('adds to `app.head` on a host that only renders `app.head`', () => {
    const nuxt = createNuxt({ _serverHead: undefined })
    runWithNuxtContext(nuxt, () => setGlobalHead({ script: [{ innerHTML: 'a()' }] }, { mode: 'server' }))

    expect(nuxt.options.app.head.script).toEqual([{ innerHTML: 'a()' }, { src: '/shared.js' }])
  })
})

describe('getServerAppHead', () => {
  it('renders the tags added with `mode: \'server\'` after those of `app.head`', () => {
    const nuxt = createNuxt({ _serverHead: { script: [{ innerHTML: 'a()' }], style: [{ innerHTML: '.a{}' }] } })

    expect(getServerAppHead(nuxt)).toEqual({
      title: 'app',
      script: [{ src: '/shared.js' }, { innerHTML: 'a()' }],
      style: [{ innerHTML: '.a{}' }],
    })
    expect(nuxt.options.app.head).toEqual({ title: 'app', script: [{ src: '/shared.js' }] })
  })

  it('is `app.head` on a host without server-only tags', () => {
    const nuxt = createNuxt({ _serverHead: undefined })

    expect(getServerAppHead(nuxt)).toBe(nuxt.options.app.head)
  })
})
