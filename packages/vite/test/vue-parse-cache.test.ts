import { describe, expect, it } from 'vitest'
import { createHooks } from 'hookable'
import type { Nuxt, NuxtHooks } from '@nuxt/schema'
import * as compiler from 'vue/compiler-sfc'
import { cacheSfcParse } from '../src/utils/sfc-parse-cache.ts'

describe('production SFC parse cache', () => {
  it.each([false, true])('reuses production parses and clears them on build:done (dev=%s)', async (dev) => {
    const hooks = createHooks<NuxtHooks>()
    const nuxt = {
      options: { dev, sourcemap: { client: false, server: false } },
      hook: hooks.hook,
    } as unknown as Nuxt

    let calls = 0
    const { parse } = cacheSfcParse(nuxt, {
      ...compiler,
      parse: (...args: Parameters<typeof compiler.parse>) => {
        calls++
        return compiler.parse(...args)
      },
    })
    const source = '<template><div>first</div></template>'
    const options = { filename: '/cache-test.vue', sourceMap: true }

    expect(parse(source, options).descriptor.template?.content).toBe('<div>first</div>')
    expect(parse(source, { ...options }).descriptor.template?.content).toBe('<div>first</div>')
    expect(calls).toBe(dev ? 2 : 1)

    const withoutMap = parse(source, { ...options, sourceMap: false })
    expect(withoutMap.descriptor.template?.map).toBeUndefined()
    expect(calls).toBe(dev ? 3 : 2)

    expect(parse(source.replace('first', 'second'), options).descriptor.template?.content).toBe('<div>second</div>')
    expect(calls).toBe(dev ? 4 : 3)

    expect(parse(source, { ...options, filename: '/other.vue' }).descriptor.filename).toBe('/other.vue')
    expect(calls).toBe(dev ? 5 : 4)

    const templateParseOptions = { comments: true }
    expect(parse(source, { ...options, templateParseOptions }).descriptor.template?.content).toBe('<div>first</div>')
    expect(calls).toBe(dev ? 6 : 5)
    expect(parse(source, { ...options, templateParseOptions }).descriptor.template?.content).toBe('<div>first</div>')
    expect(calls).toBe(dev ? 7 : 5)

    await hooks.callHook('build:done')
    expect(parse(source, { ...options, templateParseOptions }).descriptor.template?.content).toBe('<div>first</div>')
    expect(calls).toBe(dev ? 8 : 6)
  })
})
