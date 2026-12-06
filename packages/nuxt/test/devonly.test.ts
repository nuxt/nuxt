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

  it('should not delete production markup after a self-closing DevOnly -> nuxt#37412', async () => {
    const source = `<template>
  <div id="wrap">
    <DevOnly />
    <main>Important production content</main>
    <DevOnly>
      <div>debug</div>
      <template #fallback><span>prod fallback</span></template>
    </DevOnly>
  </div>
</template>`

    const result = await viteTransform(source, 'app.vue')

    expect(result).toContain('<main>Important production content</main>')
    expect(result).toContain('<span>prod fallback</span>')
    expect(result).not.toContain('DevOnly')
    expect(result).not.toContain('debug')
  })

  it('should remove nested DevOnly blocks as a whole -> nuxt#37412', async () => {
    const source = `<template>
  <DevOnly>
    outer-start
    <DevOnly>inner</DevOnly>
    outer-end
  </DevOnly>
</template>`

    const result = await viteTransform(source, 'app.vue')

    expect(result).not.toContain('DevOnly')
    expect(result).not.toContain('outer-start')
    expect(result).not.toContain('inner')
    expect(result).not.toContain('outer-end')
  })

  it('should ignore commented-out DevOnly tags -> nuxt#37412', async () => {
    const source = `<template>
  <!-- <DevOnly> -->
  <p>Production content</p>
  <DevOnly>debug</DevOnly>
</template>`

    const result = await viteTransform(source, 'app.vue')

    expect(result).toContain('<!-- <DevOnly> -->')
    expect(result).toContain('<p>Production content</p>')
    expect(result).not.toContain('debug')
  })

  it('should not rewrite DevOnly lookalikes inside <script setup> -> nuxt#37412', async () => {
    const source = `<script setup lang="ts">
const docExample = '<DevOnly>debug</DevOnly>'
const controlExample = 'control'
</script>
<template>
  <div id="doc">PREFIX:{{ docExample }}:SUFFIX|CTRL:{{ controlExample }}</div>
</template>`

    // No DevOnly element exists in the template, so the file is untouched.
    const result = await viteTransform(source, 'app.vue')

    expect(result).toBeUndefined()
  })

  it('should keep <script> strings untouched while stripping template DevOnly -> nuxt#37412', async () => {
    const source = `<script setup lang="ts">
const docExample = '<DevOnly>debug</DevOnly>'
</script>
<template>
  <div><DevOnly>dev-only</DevOnly><p>keep</p></div>
</template>`

    const result = await viteTransform(source, 'app.vue')

    expect(result).toContain(`const docExample = '<DevOnly>debug</DevOnly>'`)
    expect(result).toContain('<p>keep</p>')
    expect(result).not.toContain('dev-only')
  })

  it('should remove a lone self-closing DevOnly -> nuxt#37412', async () => {
    const source = `<template>
  <div><DevOnly /><p>keep me</p></div>
</template>`

    const result = await viteTransform(source, 'app.vue')

    expect(result).not.toContain('DevOnly')
    expect(result).toContain('<p>keep me</p>')
  })

  it('should keep fallback content for v-slot:fallback and fallback -> nuxt#37412', async () => {
    const source = `<template><DevOnly><div>d1</div><template v-slot:fallback><span>f1</span></template></DevOnly><DevOnly><div>d2</div><template fallback><span>f2</span></template></DevOnly></template>`

    const result = await viteTransform(source, 'app.vue')

    expect(result).toContain('<span>f1</span>')
    expect(result).toContain('<span>f2</span>')
    expect(result).not.toContain('d1')
    expect(result).not.toContain('d2')
  })
})
