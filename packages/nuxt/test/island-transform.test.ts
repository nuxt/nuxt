import { describe, expect, it, vi } from 'vitest'
import type { Component } from '@nuxt/schema'
import { withDiagnosticsAsync } from '../../../test/capture-console.ts'
import { ComponentsChunkPlugin, IslandsTransformPlugin } from '../src/components/plugins/islands-transform.ts'
import { normalizeLineEndings } from './utils.ts'

const getComponents = () => [{
  filePath: 'hello.server.vue',
  mode: 'server',
  pascalName: 'HelloWorld',
  island: true,
  kebabName: 'hello-world',
  chunkName: 'components/hello-world',
  export: 'default',
  shortPath: '',
  prefetch: false,
  preload: false,
}] as Component[]

const pluginWebpack = IslandsTransformPlugin({
  getComponents,
  selectiveClient: true,
}).raw({}, { framework: 'webpack', webpack: { compiler: {} as any }, versions: {} }) as { transform: { handler: (code: string, id: string) => { code: string } | null } }

async function viteTransform (source: string, id: string, selectiveClient: boolean | 'deep' = false, getServerPages: () => string[] = () => []) {
  const vitePlugin = IslandsTransformPlugin({
    getComponents,
    getServerPages,
    selectiveClient,
  }).raw({}, { framework: 'vite', versions: {} }) as { transform: { handler: (code: string, id: string) => { code: string } | null } }

  const result = await vitePlugin.transform.handler(source, id)
  return typeof result === 'string' ? result : result!.code
}

const webpackTransform = async (source: string, id: string) => {
  // eslint-disable-next-line @typescript-eslint/no-unsafe-function-type
  const result = await (pluginWebpack.transform.handler! as Function)(source, id)
  return typeof result === 'string' ? result : result?.code
}

describe('islandTransform - server and island components', () => {
  describe('slots', () => {
    it('expect slot transform to match inline snapshot', async () => {
      const result = await viteTransform(`<template>
      <div>
        <slot />

        <slot name="named" :some-data="someData" />
        <slot
          name="other"
          :some-data="someData"
        />
      </div>
      </template>
      <script setup lang="ts">
      const someData = 'some data'

      </script>`,
      'hello.server.vue')

      expect(normalizeLineEndings(result)).toMatchInlineSnapshot(`
        "<template>
              <div>
                <NuxtTeleportSsrSlot name="default" :props="undefined"><slot /></NuxtTeleportSsrSlot>

                <NuxtTeleportSsrSlot name="named" :props="[{ [\`some-data\`]: someData }]"><slot name="named" :some-data="someData" /></NuxtTeleportSsrSlot>
                <NuxtTeleportSsrSlot name="other" :props="[{ [\`some-data\`]: someData }]"><slot
                  name="other"
                  :some-data="someData"
                /></NuxtTeleportSsrSlot>
              </div>
              </template>
              <script setup lang="ts">
        import { mergeProps as __mergeProps } from 'vue'
        import { vforToArray as __vforToArray } from '#app/components/utils'
        import NuxtTeleportIslandComponent from '#app/components/nuxt-teleport-island-component'
        import NuxtTeleportSsrSlot from '#app/components/nuxt-teleport-island-slot'
              const someData = 'some data'

              </script>"
      `)
    })

    it('generates bindings when props are needed to be merged', async () => {
      const result = await viteTransform(`<script setup lang="ts">
withDefaults(defineProps<{ things?: any[]; somethingElse?: string }>(), {
  things: () => [],
  somethingElse: "yay",
});
</script>

<template>
  <template v-for="thing in things">
    <slot name="thing" v-bind="thing" />
  </template>
</template>
`, 'hello.server.vue')

      expect(normalizeLineEndings(result)).toMatchInlineSnapshot(`
        "<script setup lang="ts">
        import { mergeProps as __mergeProps } from 'vue'
        import { vforToArray as __vforToArray } from '#app/components/utils'
        import NuxtTeleportIslandComponent from '#app/components/nuxt-teleport-island-component'
        import NuxtTeleportSsrSlot from '#app/components/nuxt-teleport-island-slot'
        withDefaults(defineProps<{ things?: any[]; somethingElse?: string }>(), {
          things: () => [],
          somethingElse: "yay",
        });
        </script>

        <template>
          <template v-for="thing in things">
            <NuxtTeleportSsrSlot name="thing" :props="[__mergeProps(thing, {  })]"><slot name="thing" v-bind="thing" /></NuxtTeleportSsrSlot>
          </template>
        </template>
        "
      `)
    })

    it('injects helpers into a setup block when the SFC uses the Options API (#35876)', async () => {
      const result = await viteTransform(`<template>
  <div v-for="item in items" :key="item"><slot :item="item" /></div>
</template>
<script lang="ts">
export default {
  props: { items: { type: Array, required: true } },
}
</script>
`, 'hello.server.vue')
      expect(result).toContain('<script setup lang="ts">')
      expect(result.match(/mergeProps as __mergeProps/g)).toHaveLength(1)
    })

    it('injects helpers once when the SFC has both <script> and <script setup>', async () => {
      const result = await viteTransform(`<template>
  <div v-for="item in items" :key="item"><slot :item="item" /></div>
</template>
<script lang="ts">
export const foo = 'bar'
</script>
<script setup lang="ts">
defineProps<{ items: any[] }>()
</script>
`, 'hello.server.vue')
      expect(result.match(/mergeProps as __mergeProps/g)).toHaveLength(1)
      expect(result).toContain(`<script setup lang="ts">\nimport { mergeProps as __mergeProps }`)
    })

    it('does not treat a non-setup script as a setup block', async () => {
      const result = await viteTransform(`<template>
  <div v-for="item in items" :key="item"><slot :item="item" /></div>
</template>
<script lang="ts" data-setup="true">
export default {
  props: { items: { type: Array, required: true } },
}
</script>
`, 'hello.server.vue')
      expect(result).toContain('<script setup lang="ts">')
      expect(result.match(/mergeProps as __mergeProps/g)).toHaveLength(1)
      expect(result.indexOf('__mergeProps')).toBeLessThan(result.indexOf('data-setup'))
    })

    it('ignores script openers inside comments and string literals', async () => {
      const result = await viteTransform(`<template>
  <div v-for="item in items" :key="item"><slot :item="item" /></div>
</template>
<!-- <script setup> -->
<script lang="ts">
const example = '<script setup>'
export default {
  props: { items: { type: Array, required: true } },
}
</script>
`, 'hello.server.vue')
      expect(result).toContain('<script setup lang="ts">')
      expect(result.match(/mergeProps as __mergeProps/g)).toHaveLength(1)
      expect(result.indexOf('__mergeProps')).toBeLessThan(result.indexOf('<!--'))
    })

    it('ignores an unclosed script opener in a line comment within <script setup> (#35893)', async () => {
      const result = await viteTransform(`<script lang="ts" setup>
// <script>
const fields: any[] = []
</script>

<template>
  <div>
    <div v-for="f in fields"><slot /></div>
  </div>
</template>
`, 'hello.server.vue')
      expect(result.match(/mergeProps as __mergeProps/g)).toHaveLength(1)
      expect(result.indexOf('__mergeProps')).toBeLessThan(result.indexOf('// <script>'))
    })

    it('expect slot fallback transform to match inline snapshot', async () => {
      const result = await viteTransform(`<template>
      <div>
        <slot :some-data="someData">
          <div>fallback</div>
        </slot>
      </div>
      </template>
      <script setup lang="ts">
      const someData = 'some data'

      </script>`,
      'hello.server.vue')

      expect(normalizeLineEndings(result)).toMatchInlineSnapshot(`
        "<template>
              <div>
                <NuxtTeleportSsrSlot name="default" :props="[{ [\`some-data\`]: someData }]"><slot :some-data="someData"/><template #fallback>
                  <div>fallback</div>
                </template></NuxtTeleportSsrSlot>
              </div>
              </template>
              <script setup lang="ts">
        import { mergeProps as __mergeProps } from 'vue'
        import { vforToArray as __vforToArray } from '#app/components/utils'
        import NuxtTeleportIslandComponent from '#app/components/nuxt-teleport-island-component'
        import NuxtTeleportSsrSlot from '#app/components/nuxt-teleport-island-slot'
              const someData = 'some data'

              </script>"
      `)
    })

    it('expect slot transform with fallback and no name to match inline snapshot #23209', async () => {
      const result = await viteTransform(`<template>
      <div>
        <UCard>
          <template #header>
            <h3>Partial Hydration Example - Server - {{ count }}</h3>
          </template>
          <template #default>
            <p>message: {{ message }}</p>
            <p>Below is the slot I want to be hydrated on the client</p>
            <div>
              <slot>
                This is the default content of the slot, I should not see this after
                the client loading has completed.
              </slot>
            </div>
            <p>Above is the slot I want to be hydrated on the client</p>
          </template>
        </UCard>
      </div>
    </template>

    <script setup lang="ts">
    export interface Props {
      count?: number;
    }
    const props = withDefaults(defineProps<Props>(), { count: 0 });

    const message = "Hello World";
    </script>
    `,
      'hello.server.vue')

      expect(normalizeLineEndings(result)).toMatchInlineSnapshot(`
        "<template>
              <div>
                <UCard>
                  <template #header>
                    <h3>Partial Hydration Example - Server - {{ count }}</h3>
                  </template>
                  <template #default>
                    <p>message: {{ message }}</p>
                    <p>Below is the slot I want to be hydrated on the client</p>
                    <div>
                      <NuxtTeleportSsrSlot name="default" :props="undefined"><slot/><template #fallback>
                        This is the default content of the slot, I should not see this after
                        the client loading has completed.
                      </template></NuxtTeleportSsrSlot>
                    </div>
                    <p>Above is the slot I want to be hydrated on the client</p>
                  </template>
                </UCard>
              </div>
            </template>

            <script setup lang="ts">
        import { mergeProps as __mergeProps } from 'vue'
        import { vforToArray as __vforToArray } from '#app/components/utils'
        import NuxtTeleportIslandComponent from '#app/components/nuxt-teleport-island-component'
        import NuxtTeleportSsrSlot from '#app/components/nuxt-teleport-island-slot'
            export interface Props {
              count?: number;
            }
            const props = withDefaults(defineProps<Props>(), { count: 0 });

            const message = "Hello World";
            </script>
            "
      `)
    })

    it('expect v-if/v-else/v-else-if to be set in teleport component wrapper', async () => {
      const result = await viteTransform(`<script setup lang="ts">
      const foo = true;
      </script>
      <template>
      <slot v-if="foo" />
      <slot v-else-if="test" />
      <slot v-else />
      </template>
      `, 'hello.server.vue', true)

      expect(normalizeLineEndings(result)).toMatchInlineSnapshot(`
        "<script setup lang="ts">
        import { mergeProps as __mergeProps } from 'vue'
        import { vforToArray as __vforToArray } from '#app/components/utils'
        import NuxtTeleportIslandComponent from '#app/components/nuxt-teleport-island-component'
        import NuxtTeleportSsrSlot from '#app/components/nuxt-teleport-island-slot'
              const foo = true;
              </script>
              <template>
              <NuxtTeleportSsrSlot v-if="foo" name="default" :props="undefined"><slot  /></NuxtTeleportSsrSlot>
              <NuxtTeleportSsrSlot v-else-if="test" name="default" :props="undefined"><slot  /></NuxtTeleportSsrSlot>
              <NuxtTeleportSsrSlot v-else name="default" :props="undefined"><slot  /></NuxtTeleportSsrSlot>
              </template>
              "
      `)
    })
  })

  describe('nuxt-client', () => {
    describe('vite', () => {
      it('test transform with vite', async () => {
        const result = await viteTransform(`<template>
        <div>
          <HelloWorld />
          <HelloWorld nuxt-client />
        </div>
      </template>

      <script setup lang="ts">
      import HelloWorld from './HelloWorld.vue'
      </script>
      `, 'hello.server.vue', true)

        expect(normalizeLineEndings(result)).toMatchInlineSnapshot(`
          "<template>
                  <div>
                    <HelloWorld />
                    <NuxtTeleportIslandComponent :nuxt-client="true"><HelloWorld /></NuxtTeleportIslandComponent>
                  </div>
                </template>

                <script setup lang="ts">
          import { mergeProps as __mergeProps } from 'vue'
          import { vforToArray as __vforToArray } from '#app/components/utils'
          import NuxtTeleportIslandComponent from '#app/components/nuxt-teleport-island-component'
          import NuxtTeleportSsrSlot from '#app/components/nuxt-teleport-island-slot'
                import HelloWorld from './HelloWorld.vue'
                </script>
                "
        `)
      })

      it('test dynamic nuxt-client', async () => {
        const result = await viteTransform(`<template>
        <div>
          <HelloWorld />
          <HelloWorld :nuxt-client="nuxtClient" />
        </div>
      </template>

      <script setup lang="ts">
      import HelloWorld from './HelloWorld.vue'

      const nuxtClient = false
      </script>
      `, 'hello.server.vue', true)

        expect(normalizeLineEndings(result)).toMatchInlineSnapshot(`
          "<template>
                  <div>
                    <HelloWorld />
                    <NuxtTeleportIslandComponent :nuxt-client="nuxtClient"><HelloWorld /></NuxtTeleportIslandComponent>
                  </div>
                </template>

                <script setup lang="ts">
          import { mergeProps as __mergeProps } from 'vue'
          import { vforToArray as __vforToArray } from '#app/components/utils'
          import NuxtTeleportIslandComponent from '#app/components/nuxt-teleport-island-component'
          import NuxtTeleportSsrSlot from '#app/components/nuxt-teleport-island-slot'
                import HelloWorld from './HelloWorld.vue'

                const nuxtClient = false
                </script>
                "
        `)
      })

      it('should not transform if disabled', async () => {
        const result = await withDiagnosticsAsync(() => viteTransform(`<template>
        <div>
          <HelloWorld />
          <HelloWorld :nuxt-client="nuxtClient" />
        </div>
      </template>

      <script setup lang="ts">
      import HelloWorld from './HelloWorld.vue'

      const nuxtClient = false
      </script>
      `, 'hello.server.vue', false), 'NUXT_B3007')

        expect(normalizeLineEndings(result)).toMatchInlineSnapshot(`
          "<template>
                  <div>
                    <HelloWorld />
                    <HelloWorld :nuxt-client="nuxtClient" />
                  </div>
                </template>

                <script setup lang="ts">
          import { mergeProps as __mergeProps } from 'vue'
          import { vforToArray as __vforToArray } from '#app/components/utils'
          import NuxtTeleportIslandComponent from '#app/components/nuxt-teleport-island-component'
          import NuxtTeleportSsrSlot from '#app/components/nuxt-teleport-island-slot'
                import HelloWorld from './HelloWorld.vue'

                const nuxtClient = false
                </script>
                "
        `)
      })

      it('should add import if there is no scripts in the SFC', async () => {
        const result = await viteTransform(`<template>
        <div>
          <HelloWorld />
          <HelloWorld nuxt-client />
        </div>
      </template>

      `, 'hello.server.vue', true)

        expect(result).toMatchInlineSnapshot(`
          "<script setup>
          import { mergeProps as __mergeProps } from 'vue'
          import { vforToArray as __vforToArray } from '#app/components/utils'
          import NuxtTeleportIslandComponent from '#app/components/nuxt-teleport-island-component'
          import NuxtTeleportSsrSlot from '#app/components/nuxt-teleport-island-slot'</script><template>
                  <div>
                    <HelloWorld />
                    <NuxtTeleportIslandComponent :nuxt-client="true"><HelloWorld /></NuxtTeleportIslandComponent>
                  </div>
                </template>

                "
        `)
        expect(result).toContain('import NuxtTeleportIslandComponent from \'#app/components/nuxt-teleport-island-component\'')
      })

      it('should not wrap an existing NuxtTeleportIslandComponent (#34817)', async () => {
        const result = await viteTransform(`<template>
        <div>
          <NuxtTeleportIslandComponent :nuxt-client="true">
            <HelloWorld />
          </NuxtTeleportIslandComponent>
        </div>
      </template>

      <script setup lang="ts">
      import HelloWorld from './HelloWorld.vue'
      </script>
      `, 'hello.server.vue', true)

        const openTags = result.match(/<NuxtTeleportIslandComponent\b/g) ?? []
        const closeTags = result.match(/<\/NuxtTeleportIslandComponent>/g) ?? []
        expect(openTags).toHaveLength(1)
        expect(closeTags).toHaveLength(1)
        expect(result).not.toMatch(/<NuxtTeleportIslandComponent[^>]*>\s*<NuxtTeleportIslandComponent/)
      })

      it('should move v-if to the wrapper component', async () => {
        const result = await viteTransform(`<template>
        <div>
        <HelloWorld v-if="false" nuxt-client />
        <HelloWorld v-else-if="true" nuxt-client />
        <HelloWorld v-else nuxt-client />
        </div>
      </template>
      `, 'hello.server.vue', true)

        expect(result).toMatchInlineSnapshot(`
          "<script setup>
          import { mergeProps as __mergeProps } from 'vue'
          import { vforToArray as __vforToArray } from '#app/components/utils'
          import NuxtTeleportIslandComponent from '#app/components/nuxt-teleport-island-component'
          import NuxtTeleportSsrSlot from '#app/components/nuxt-teleport-island-slot'</script><template>
                  <div>
                  <NuxtTeleportIslandComponent v-if="false" :nuxt-client="true"><HelloWorld  /></NuxtTeleportIslandComponent>
                  <NuxtTeleportIslandComponent v-else-if="true" :nuxt-client="true"><HelloWorld  /></NuxtTeleportIslandComponent>
                  <NuxtTeleportIslandComponent v-else :nuxt-client="true"><HelloWorld  /></NuxtTeleportIslandComponent>
                  </div>
                </template>
                "
        `)
      })
    })

    describe('webpack', () => {
      it('test transform with webpack', async () => {
        const spyOnWarn = vi.spyOn(console, 'warn').mockImplementation(() => {})
        const result = await webpackTransform(`<template>
        <div>
          <!-- should not be wrapped by NuxtTeleportIslandComponent -->
          <HelloWorld />

          <!-- should be not wrapped by NuxtTeleportIslandComponent for now -->
          <HelloWorld nuxt-client />
        </div>
      </template>

      <script setup lang="ts">
      import HelloWorld from './HelloWorld.vue'

      const someData = 'some data'
      </script>
      `, 'hello.server.vue')
        expect(normalizeLineEndings(result)).toMatchInlineSnapshot(`
          "<template>
                  <div>
                    <!-- should not be wrapped by NuxtTeleportIslandComponent -->
                    <HelloWorld />

                    <!-- should be not wrapped by NuxtTeleportIslandComponent for now -->
                    <HelloWorld nuxt-client />
                  </div>
                </template>

                <script setup lang="ts">
          import { mergeProps as __mergeProps } from 'vue'
          import { vforToArray as __vforToArray } from '#app/components/utils'
          import NuxtTeleportIslandComponent from '#app/components/nuxt-teleport-island-component'
          import NuxtTeleportSsrSlot from '#app/components/nuxt-teleport-island-slot'
                import HelloWorld from './HelloWorld.vue'

                const someData = 'some data'
                </script>
                "
        `)

        expect(spyOnWarn).toHaveBeenCalledWith(expect.stringContaining('only supported with the Vite builder'))
        expect(spyOnWarn).toHaveBeenCalledWith(expect.stringContaining('hello.server.vue'))
        spyOnWarn.mockRestore()
      })

      it('warns about nuxt-client once per file source, however many requests transform it', async () => {
        const plugin = IslandsTransformPlugin({ getComponents, selectiveClient: true })
          .raw({}, { framework: 'webpack', webpack: { compiler: {} as any }, versions: {} }) as { transform: { handler: (code: string, id: string) => Promise<unknown> } }
        const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
        const source = '<template><HelloWorld nuxt-client /></template>'

        await plugin.transform.handler(source, 'hello.server.vue')
        await plugin.transform.handler(source, 'hello.server.vue?vue&type=template')
        expect(warn).toHaveBeenCalledTimes(1)

        await plugin.transform.handler(`<template><div>${source}</div></template>`, 'hello.server.vue')
        expect(warn).toHaveBeenCalledTimes(2)
        warn.mockRestore()
      })

      it('warns again about a restored nuxt-client after the file changes on disk in development', async () => {
        const hooks: Record<string, (event: string, path: string) => void> = {}
        const nuxt = { options: { dev: true, srcDir: '/app' }, hook: (name: string, fn: (event: string, path: string) => void) => { hooks[name] = fn } } as any
        const plugin = IslandsTransformPlugin({ getComponents, selectiveClient: true, nuxt })
          .raw({}, { framework: 'webpack', webpack: { compiler: {} as any }, versions: {} }) as { transform: { handler: (code: string, id: string) => Promise<unknown> } }
        const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
        const source = '<template><HelloWorld nuxt-client /></template>'

        await plugin.transform.handler(source, '/app/hello.server.vue')
        hooks['builder:watch']!('change', 'hello.server.vue')
        await plugin.transform.handler(source, '/app/hello.server.vue')
        expect(warn).toHaveBeenCalledTimes(2)
        warn.mockRestore()
      })
    })
  })

  // https://github.com/nuxt/nuxt/issues/30005
  describe('selectiveClient: "deep" with non-island components', () => {
    it('does not wrap <slot/> in NuxtTeleportSsrSlot for non-island Vue files', async () => {
      const source = `<script setup lang="ts">
defineProps<{ to: string }>()
</script>

<template>
<a :href="to"><slot /></a>
</template>
`
      const result = await viteTransform(source, 'components/Link.vue', 'deep')
      // Link.vue is a regular component (not registered as an island);
      // its <slot/> must remain a normal Vue slot so its contents render.
      expect(result).toContain('<a :href="to"><slot /></a>')
      expect(result).not.toContain('<NuxtTeleportSsrSlot')
    })

    it('still wraps <slot/> in NuxtTeleportSsrSlot for island components in deep mode', async () => {
      const source = `<template>
<div><slot /></div>
</template>
`
      const result = await viteTransform(source, 'hello.server.vue', 'deep')
      expect(result).toContain('<NuxtTeleportSsrSlot')
    })

    it('still wraps nuxt-client on non-island components in deep mode', async () => {
      const source = `<template>
<div><HelloWorld nuxt-client /></div>
</template>

<script setup lang="ts">
import HelloWorld from './HelloWorld.vue'
</script>
`
      const result = await viteTransform(source, 'components/Wrapper.vue', 'deep')
      // The nuxt-client wrapping is the whole point of `'deep'` mode and
      // must keep working for non-island files.
      expect(result).toContain('<NuxtTeleportIslandComponent :nuxt-client=')
    })
  })

  // https://github.com/nuxt/nuxt/issues/30016
  describe('selectiveClient: true with island pages', () => {
    it('wraps nuxt-client used directly inside a server page', async () => {
      const source = `<template>
<div><InteractiveButton nuxt-client /></div>
</template>

<script setup lang="ts">
import InteractiveButton from '~/components/InteractiveButton.vue'
</script>
`
      const pageFile = 'pages/index.server.vue'
      const result = await viteTransform(source, pageFile, true, () => [pageFile])
      expect(result).toContain('<NuxtTeleportIslandComponent :nuxt-client=')
    })
  })
})

describe('components chunk', () => {
  function setup (waitForClientBuild: () => Promise<void>) {
    const plugins = ComponentsChunkPlugin({
      dev: false,
      getComponents: () => [{ filePath: '/app/components/Counter.vue', mode: 'all', pascalName: 'Counter' } as Component],
      paths: new Map(),
      waitForClientBuild,
    })
    const client = plugins.find(p => p.name === 'nuxt:components-chunk:client')!
    const server = plugins.find(p => p.name === 'nuxt:components-chunk:server')!
    return {
      buildClient () {
        (client.buildStart as (this: unknown) => void).call({ emitFile: () => 'ref' })
        ;(client.generateBundle as (this: unknown, options: unknown, bundle: object) => void).call({ getFileName: () => '_nuxt/Counter.js' }, {}, {})
      },
      load (environment: string) {
        const load = server.load as { handler: (this: unknown, id: string) => Promise<string> }
        return load.handler.call({ environment: { name: environment } }, '\0nuxt-component-chunk')
      },
    }
  }

  it('should not wait for the client build when loaded by the client build', async () => {
    const { load } = setup(() => new Promise(() => {}))
    await expect(load('client')).resolves.toBe('export default {}')
  })

  it('should include client chunk paths when loaded by the server build before the client build finishes', async () => {
    let finish!: () => void
    const { buildClient, load } = setup(() => new Promise((resolve) => { finish = resolve }))
    const result = load('ssr')
    buildClient()
    finish()
    expect(await result).toContain('Counter: "/_nuxt/Counter.js"')
  })
})
