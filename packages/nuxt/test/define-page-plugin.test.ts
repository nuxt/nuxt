import { describe, expect, it } from 'vitest'
import { DefinePagePlugin } from '../src/pages/plugins/define-page.ts'

type DefinePagePluginInstance = { transform: { handler: (code: string, id: string) => { code: string } | undefined } }

function createPlugin () {
  return DefinePagePlugin({ isPage: () => true }).raw({}, {} as never) as DefinePagePluginInstance
}

describe('definePage plugin', () => {
  it('removes the macro from a page', async () => {
    const result = await createPlugin().transform.handler(`<script setup lang="ts">
definePage({ name: 'custom' })
</script>`, '/app/pages/index.vue')
    expect(result?.code).not.toContain('definePage')
  })

  it('leaves a page without definePage unchanged', async () => {
    expect(await createPlugin().transform.handler('<template><div /></template>', '/app/pages/index.vue')).toBeUndefined()
  })

  it('ignores files that are not pages', async () => {
    const plugin = DefinePagePlugin({ isPage: () => false }).raw({}, {} as never) as DefinePagePluginInstance
    expect(await plugin.transform.handler(`<script setup>definePage({ name: 'custom' })</script>`, '/app/components/foo.vue')).toBeUndefined()
  })
})
