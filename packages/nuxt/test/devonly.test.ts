import { describe, expect, it } from 'vitest'
import { DevOnlyPlugin } from '../src/core/plugins/dev-only.ts'
import type { DevOnlyPluginOptions } from '../src/core/plugins/dev-only.ts'
import { normalizeLineEndings } from './utils.ts'

const createViteTransform = (options?: DevOnlyPluginOptions) => {
  const pluginVite = DevOnlyPlugin(options).raw({}, { framework: 'vite', versions: {} }) as { transform: { handler: (code: string, id: string) => Promise<{ code: string } | undefined> } }
  return async (source: string, id: string) => {
    const result = await pluginVite.transform.handler(source, id)
    return typeof result === 'string' ? result : result?.code
  }
}

const viteTransform = createViteTransform()

describe('test devonly transform ', () => {
  it('preserves production content after a self-closing DevOnly', async () => {
    const source = '<template><div><DevOnly /><main>Important production content</main><DevOnly>debug<template #fallback><span>prod fallback</span></template></DevOnly></div></template>'
    expect(await viteTransform(source, '/app.vue')).toBe('<template><div><main>Important production content</main><span>prod fallback</span></div></template>')
  })

  it.each(['DevOnly', 'dev-only', 'LazyDevOnly', 'lazy-dev-only'])('matches standalone self-closing %s in the transform filter', async (tag) => {
    const plugin = DevOnlyPlugin().raw({}, { framework: 'vite', versions: {} }) as {
      transform: { filter: { id: { include: RegExp[] }, code: { include: RegExp } } }
    }
    const source = `<template><${tag}/><main>production</main></template>`
    expect(plugin.transform.filter.id.include.some(re => re.test('/app.vue'))).toBe(true)
    expect(plugin.transform.filter.code.include.test(source)).toBe(true)
    expect(plugin.transform.filter.code.include.test(`<template><${tag}Extra /></template>`)).toBe(false)
    expect(await viteTransform(source, '/app.vue')).toBe('<template><main>production</main></template>')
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
    const source = '<div><DevOnly /><p>content</p><DevOnly>debug<template #fallback><span>fallback</span></template></DevOnly></div>'
    expect(await viteTransform(source, '/app.vue?vue&type=template')).toBe('<div><p>content</p><span>fallback</span></div>')
  })

  it('skips non-html template block requests', async () => {
    const source = '<DevOnly>debug</DevOnly>'
    expect(await viteTransform(source, '/app.vue?vue&type=template&lang=pug')).toBeUndefined()
  })

  it('transforms Vue macro requests consistently with the original file', async () => {
    const source = `<script setup>const example = '<DevOnly>literal</DevOnly>'</script><template><DevOnly>debug</DevOnly><p>content</p></template>`
    expect(await viteTransform(source, '/app.vue?macro=true')).toBe(`<script setup>const example = '<DevOnly>literal</DevOnly>'</script><template><p>content</p></template>`)
  })

  it('leaves lookalikes in attributes and interpolations untouched', async () => {
    const source = `<template><div title="<DevOnly>debug</DevOnly>">{{ '<DevOnly>debug</DevOnly>' }}</div><DevOnly>debug</DevOnly></template>`
    expect(await viteTransform(source, '/app.vue')).toBe(`<template><div title="<DevOnly>debug</DevOnly>">{{ '<DevOnly>debug</DevOnly>' }}</div></template>`)
  })

  it('preserves literal DevOnly elements inside v-pre', async () => {
    const source = '<template><div v-pre><DevOnly>literal</DevOnly></div><DevOnly v-pre>self</DevOnly><DevOnly>debug</DevOnly></template>'
    expect(await viteTransform(source, '/app.vue')).toBe('<template><div v-pre><DevOnly>literal</DevOnly></div><DevOnly v-pre>self</DevOnly></template>')
  })

  it('uses configured interpolation delimiters when parsing templates', async () => {
    const transformWithDelimiters = createViteTransform({ getDelimiters: () => ['[[', ']]'] })
    const source = `<template><div>{{ <DevOnly>debug</DevOnly> }}[[ '<DevOnly>literal</DevOnly>' ]]</div></template>`
    expect(await transformWithDelimiters(source, '/app.vue')).toBe(`<template><div>{{  }}[[ '<DevOnly>literal</DevOnly>' ]]</div></template>`)
  })

  it('leaves unclosed fallback templates untouched', async () => {
    const source = '<template><DevOnly><template #fallback><span>fallback</span></DevOnly></template>'
    expect(await viteTransform(source, '/app.vue')).toBeUndefined()
  })

  it('preserves conditional chains when removing conditional DevOnly elements', async () => {
    expect(await viteTransform('<template><DevOnly v-if="enabled" /><div v-else>production</div></template>', '/app.vue'))
      .toBe('<template><template v-if="enabled"></template><div v-else>production</div></template>')

    expect(await viteTransform('<template><DevOnly v-if="enabled">debug</DevOnly><!-- note --><div v-else>production</div></template>', '/app.vue'))
      .toBe('<template><template v-if="enabled"></template><!-- note --><div v-else>production</div></template>')

    expect(await viteTransform('<template><div v-if="a">a</div><DevOnly v-else-if="b" /><div v-else>c</div></template>', '/app.vue'))
      .toBe('<template><div v-if="a">a</div><template v-else-if="b"></template><div v-else>c</div></template>')

    expect(await viteTransform('<template><DevOnly v-if="enabled">debug<template #fallback><span>fallback</span></template></DevOnly><div v-else>production</div></template>', '/app.vue'))
      .toBe('<template><template v-if="enabled"><span>fallback</span></template><div v-else>production</div></template>')

    expect(await viteTransform('<template><div v-if="a">a</div><DevOnly v-else>debug<template #fallback><span>fallback</span></template></DevOnly></template>', '/app.vue'))
      .toBe('<template><div v-if="a">a</div><template v-else><span>fallback</span></template></template>')

    expect(await viteTransform('<template><DevOnly v-if="enabled" /><main>production</main></template>', '/app.vue'))
      .toBe('<template><main>production</main></template>')

    expect(await viteTransform('<template><div v-if="a">a</div><DevOnly v-else>debug</DevOnly></template>', '/app.vue'))
      .toBe('<template><div v-if="a">a</div></template>')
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

    expect(normalizeLineEndings(result!)).toMatchInlineSnapshot(`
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
