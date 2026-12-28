import { describe, expect, it } from 'vitest'

import { UnctxTransformPlugin } from '../src/core/plugins/unctx.ts'
import { matchesIdFilter } from './utils.ts'

describe('unctx transform in nuxt', () => {
  it('should transform nuxt plugins', async () => {
    const code = `
      export default defineNuxtPlugin({
        async setup () {
          await Promise.resolve()
        }
      })
    `
    expect(await transform(code)).toMatchInlineSnapshot(`
      "/* _processed_nuxt_unctx_transform */
      import { executeAsync as __executeAsync } from "unctx";
      export default defineNuxtPlugin({
        async setup () {let __temp, __restore;
          ;(([__temp,__restore]=__executeAsync(()=>Promise.resolve())),await __temp,__restore());
        }
      },1)"
    `)
  })

  it('should transform vue components using defineNuxtComponent', async () => {
    const code = `
      definePageMeta({
        async middleware() {
          await Promise.resolve()
        }
      })
      export default defineNuxtComponent({
        async setup () {
          await Promise.resolve()
        }
      })
    `
    expect(await transform(code, 'app.ts')).toMatchInlineSnapshot(`
      "/* _processed_nuxt_unctx_transform */
      import { executeAsync as __executeAsync } from "unctx";
      definePageMeta({
        async middleware() {let __temp, __restore;
          ;(([__temp,__restore]=__executeAsync(()=>Promise.resolve())),await __temp,__restore());
        }
      })
      export default defineNuxtComponent({
        async setup () {let __temp, __restore;
          ;(([__temp,__restore]=__executeAsync(()=>Promise.resolve())),await __temp,__restore());
        }
      })"
    `)
  })

  it('should skip script setup pages without async target calls and respect per-environment sourcemaps', async () => {
    const setupPage = `
      definePageMeta({ layout: 'default', middleware: ['auth'] })
      export default {
        async setup () {
          await Promise.resolve()
        }
      }
    `
    expect(await transform(setupPage, 'page.vue')).toBeUndefined()

    const pluginCode = `
      export default defineNuxtPlugin({
        async setup () {
          await Promise.resolve()
        }
      })
    `
    const transformerOptions = {
      helperModule: 'unctx',
      asyncFunctions: ['defineNuxtPlugin'],
      objectDefinitions: { defineNuxtPlugin: ['setup'] },
    }
    const plugin = UnctxTransformPlugin({ sourcemap: true, transformerOptions }).raw({}, {} as any) as any
    const noMap = await plugin.transform.handler.call({ environment: { config: { build: { sourcemap: false } } } }, pluginCode, 'a.ts')
    expect(noMap).toBeDefined()
    expect(noMap.code).toContain('executeAsync as __executeAsync')
    expect(noMap.map).toBeUndefined()
    const withMap = await plugin.transform.handler.call({ environment: { config: { build: { sourcemap: true } } } }, pluginCode, 'a.ts')
    expect(withMap).toBeDefined()
    expect(withMap.code).toBe(noMap.code)
    expect(withMap.map).toBeDefined()
  })

  it('should transform async arrow callbacks with comments or Unicode-escaped parameters', async () => {
    const result = await transform(`export default defineNuxtPlugin(async nuxtApp /* unused */ => { await Promise.resolve() })`, 'plugin.ts')
    expect(result).toContain('executeAsync as __executeAsync')
    const escaped = await transform(`export default defineNuxtPlugin(async n\\u0075xt => { await Promise.resolve() })`, 'plugin.ts')
    expect(escaped).toContain('executeAsync as __executeAsync')
    const computed = await transform(`const setup = 'setup'; export default defineNuxtPlugin({ async [setup]() { await Promise.resolve() } })`, 'plugin.ts')
    expect(computed).toContain('executeAsync as __executeAsync')
  })
})

function transform (code: string, id = 'app.vue') {
  const transformerOptions = {
    helperModule: 'unctx',
    asyncFunctions: ['defineNuxtPlugin', 'defineNuxtRouteMiddleware'],
    objectDefinitions: {
      defineNuxtComponent: ['asyncData', 'setup'],
      defineNuxtPlugin: ['setup'],
      definePageMeta: ['middleware', 'validate'],
    },
  }
  const plugin = UnctxTransformPlugin({ sourcemap: false, transformerOptions }).raw({}, {} as any) as any
  return matchesIdFilter(plugin.transform.filter.id, id) ? Promise.resolve(plugin.transform.handler(code)).then((r: any) => r?.code.replace(/^ {6}/gm, '').trim()) : null
}
