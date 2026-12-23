import { describe, expect, it } from 'vitest'
import type { Nuxt } from 'nuxt/schema'

import { PrehydrateTransformPlugin } from '../src/core/plugins/prehydrate.ts'

describe('prehydrate', () => {
  const transformPlugin = PrehydrateTransformPlugin().raw({}, {} as any) as { transform: { handler: (code: string, id: string) => { code: string } | null } }

  it('should extract and minify code in onPrehydrate', async () => {
    const snippet = `
onPrehydrate(() => {
  console.log('hello world')
})
    `
    const snippet2 = `
export default {
  async setup () {
    onPrehydrate(() => {
      console.log('hello world')
    })
  }
}
    `

    for (const item of [snippet, snippet2]) {
      const { code } = await transformPlugin.transform.handler(item, 'test.ts') ?? {}
      expect(code).toContain(`onPrehydrate("(()=>{console.log(\`hello world\`)})")`)
    }
  })

  it('should add hash if required', async () => {
    const snippet = `
onPrehydrate((attr) => {
  console.log('hello world')
})
    `

    const { code } = await transformPlugin.transform.handler(snippet, 'test.ts') ?? {}
    expect(code?.trim()).toMatchInlineSnapshot(`"onPrehydrate("(e=>{console.log(\`hello world\`)})", "LPWqofgLVF")"`)
  })

  it('should transform with the oxc options of the nuxt instance it was created for', async () => {
    const nuxt = { options: { oxc: { transform: { options: { target: 'es2019' } } } } } as Pick<Nuxt, 'options'>
    const plugin = PrehydrateTransformPlugin(nuxt).raw({}, {} as any) as typeof transformPlugin
    const snippet = `onPrehydrate(() => { console.log(a ?? b) })`

    expect((await transformPlugin.transform.handler(snippet, 'test.ts'))?.code).toContain('a??b')
    expect((await plugin.transform.handler(snippet, 'test.ts'))?.code).not.toContain('??')
  })
})
