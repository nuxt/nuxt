import { describe, expect, it } from 'vitest'
import { DevOnlyPlugin } from '../src/core/plugins/dev-only.ts'
import { normalizeLineEndings } from './utils.ts'

const pluginVite = DevOnlyPlugin().raw({}, { framework: 'vite', versions: {} }) as { transform: { handler: (code: string, id: string) => { code: string } | null } }

const viteTransform = async (source: string, id: string) => {
  // eslint-disable-next-line @typescript-eslint/no-unsafe-function-type
  const result = await (pluginVite.transform.handler as Function)(source, id)
  return typeof result === 'string' ? result : result?.code
}

describe('test devonly transform ', () => {
  it('preserves production content after a self-closing DevOnly', async () => {
    const source = '<template><div><DevOnly /><main>Important production content</main><DevOnly>debug<template #fallback><span>prod fallback</span></template></DevOnly></div></template>'
    const result = await viteTransform(source, '/app.vue')
    expect(result).toContain('<main>Important production content</main>')
    expect(result).toContain('<span>prod fallback</span>')
  })

  it('removes nested DevOnly elements as a single block', async () => {
    const source = '<template><div>before<DevOnly>outer<DevOnly>inner</DevOnly>end</DevOnly>after</div></template>'
    expect(await viteTransform(source, '/app.vue')).toBe('<template><div>beforeafter</div></template>')
  })

  it('does not treat commented tags as components', async () => {
    const source = '<template><!-- <DevOnly> --><p>Production content</p><DevOnly>debug</DevOnly></template>'
    expect(await viteTransform(source, '/app.vue')).toBe('<template><!-- <DevOnly> --><p>Production content</p></template>')
  })

  it('leaves script strings untouched', async () => {
    const source = `<script setup>const example = '<DevOnly>debug</DevOnly>'</script><template><DevOnly>debug</DevOnly></template>`
    expect(await viteTransform(source, '/app.vue')).toBe(`<script setup>const example = '<DevOnly>debug</DevOnly>'</script><template></template>`)
  })

  it.each(['#fallback', 'v-slot:fallback', 'fallback'])('preserves %s content and removes nested DevOnly', async (slot) => {
    const source = `<template><DevOnly><template ${slot} data-example="a > b"><span>fallback</span><DevOnly>nested</DevOnly></template></DevOnly></template>`
    expect(await viteTransform(source, '/app.vue')).toBe('<template><span>fallback</span></template>')
  })

  it('preserves fallback content when the closing tag contains whitespace', async () => {
    const source = '<template><DevOnly><template #fallback><span>fallback</span></template ></DevOnly></template>'
    expect(await viteTransform(source, '/app.vue')).toBe('<template><span>fallback</span></template>')
  })

  it('handles a template block request', async () => {
    const source = '<div><DevOnly>debug</DevOnly><p>content</p></div>'
    expect(await viteTransform(source, '/app.vue?vue&type=template')).toBe('<div><p>content</p></div>')
  })

  it('transforms Vue macro requests consistently with the original file', async () => {
    const source = '<template><div><DevOnly>debug</DevOnly><p>content</p></div></template>'
    expect(await viteTransform(source, '/app.vue?macro=true')).toBe('<template><div><p>content</p></div></template>')
  })

  it('leaves lookalikes in attributes and interpolations untouched', async () => {
    const source = `<template><div title="<DevOnly>debug</DevOnly>">{{ '<DevOnly>debug</DevOnly>' }}</div><DevOnly>debug</DevOnly></template>`
    expect(await viteTransform(source, '/app.vue')).toBe(`<template><div title="<DevOnly>debug</DevOnly>">{{ '<DevOnly>debug</DevOnly>' }}</div></template>`)
  })

  it('preserves literal DevOnly elements inside v-pre', async () => {
    const source = '<template><div v-pre><DevOnly>literal</DevOnly></div><DevOnly>debug</DevOnly></template>'
    expect(await viteTransform(source, '/app.vue')).toBe('<template><div v-pre><DevOnly>literal</DevOnly></div></template>')
  })

  it('preserves DevOnly text in custom-delimited interpolations', async () => {
    const plugin = DevOnlyPlugin({ delimiters: ['[[', ']]'] }).raw({}, { framework: 'vite', versions: {} }) as typeof pluginVite
    const source = `<template><div>[[ '<DevOnly>literal</DevOnly>' ]]</div><DevOnly>debug</DevOnly></template>`
    const result = await plugin.transform.handler(source, '/app.vue')
    expect(result?.code).toBe(`<template><div>[[ '<DevOnly>literal</DevOnly>' ]]</div></template>`)
  })

  it('test dev only treeshaking', async () => {
    const result = await viteTransform(`<template>
    <div>
      <LazyDevOnly>
        <SomeDevOnlyComponent></SomeDevOnlyComponent>
      </LazyDevOnly>
    </div>
    <SomeComponent>
      <lazy-dev-only>
        test
      </lazy-dev-only>
    </SomeComponent>
    <div>
      <DevOnly>
        <SomeDevOnlyComponent></SomeDevOnlyComponent>
      </DevOnly>
    </div>
    <SomeComponent>
      <dev-only>
        test
      </dev-only>
    </SomeComponent>
    </template>`, 'some id')

    expect(normalizeLineEndings(result)).toMatchInlineSnapshot(`
      "<template>
          <div>
            
          </div>
          <SomeComponent>
            
          </SomeComponent>
          <div>
            
          </div>
          <SomeComponent>
            
          </SomeComponent>
          </template>"
    `)

    expect(result).not.toContain('dev-only')
    expect(result).not.toContain('DevOnly')
    expect(result).not.toContain('lazy-dev-only')
    expect(result).not.toContain('LazyDevOnly')
  })

  it('should not remove class -> nuxt#24491', async () => {
    const source = `<template>
    <DevOnly>
      <div class="red">This is red.</div>
      <template #fallback>
        <div class="red">This should also be red.</div>
      </template>
    </DevOnly>
  </template>
  `

    const result = await viteTransform(source, 'some id')

    expect(result).toMatchInlineSnapshot(`
      "<template>
          
              <div class="red">This should also be red.</div>
            
        </template>
        "
    `)
  })
})
