import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'
import ignore from 'ignore'
import type { Component, Nuxt } from '@nuxt/schema'
import { kebabCase } from 'scule'
import { join, normalize } from 'pathe'
import { findWorkspaceDir } from 'pkg-types'

import { TransformPlugin } from '../src/components/plugins/transform.ts'

describe('components:transform', () => {
  it('should transform #components imports', async () => {
    const transform = createTransformer([
      createComponent('Foo'),
      createComponent('Bar', { export: 'Bar' }),
    ])

    const code = await transform('import { Foo, Bar } from \'#components\'', '/app.vue')
    expect(code).toMatchInlineSnapshot(`
      "
      import Foo from '/Foo.vue';
      import { Bar } from '/Bar.vue';
      "
    `)
  })

  it('should ignore #components import mapping inside packages that use it internally', async () => {
    const transform = createTransformer([
      createComponent('Foo'),
      createComponent('Bar', { export: 'Bar' }),
    ])

    const dependency = fileURLToPath(new URL('./package-fixture/root/node_modules/pkg/', import.meta.url))
    const dependencyFile = join(dependency, 'foo', 'bar', 'baz')
    const dependencyImports = await transform('import { Internal, Private } from \'#components\'', dependencyFile)

    const externalPackage = fileURLToPath(new URL('./package-fixture/pkg/', import.meta.url))
    const externalPackageFile = join(externalPackage, 'foo', 'bar', 'baz')
    const externalPackageImports = await transform('import { Internal, Private } from \'#components\'', externalPackageFile)

    expect(dependencyImports).toMatchInlineSnapshot(`undefined`)
    expect(externalPackageImports).toMatchInlineSnapshot(`undefined`)
  })

  it('should correctly resolve server-only components', async () => {
    const transform = createTransformer([
      createComponent('Foo', { mode: 'server' }),
    ])

    const code = await transform('import { Foo, LazyFoo } from \'#components\'', '/app.vue')
    expect(code).toMatchInlineSnapshot(`
      "
      import Foo from '/Foo.vue?nuxt_component=server&nuxt_component_name=Foo&nuxt_component_export=default';
      import LazyFoo from '/Foo.vue?nuxt_component=server,async&nuxt_component_name=Foo&nuxt_component_export=default';
      "
    `)

    expect(await transform('', '/Foo.vue?nuxt_component=server&nuxt_component_name=Foo&nuxt_component_export=default')).toMatchInlineSnapshot(`
      "import { createServerComponent } from "<repo>/nuxt/src/components/runtime/server-component"
      export default createServerComponent("Foo")"
    `)
    expect(await transform('', '/Foo.vue?nuxt_component=server,async&nuxt_component_name=Foo&nuxt_component_export=default')).toMatchInlineSnapshot(`
      "import { createServerComponent } from "<repo>/nuxt/src/components/runtime/server-component"
      export default createServerComponent("Foo")"
    `)
    expect(await transform('', '/Foo.vue?nuxt_component=server&nuxt_component_name=Foo&nuxt_component_export=Foo')).toMatchInlineSnapshot(`
      "import { createServerComponent } from "<repo>/nuxt/src/components/runtime/server-component"
      export const Foo = createServerComponent("Foo")"
    `)
  })

  it('should skip ignored files', async () => {
    const rootDir = fileURLToPath(new URL('./package-fixture/root/', import.meta.url))
    const transform = createTransformer([createComponent('Foo')], 'all', ['ignored/**'])
    const ignoredFile = join(rootDir, 'ignored', 'app.vue')
    const includedFile = join(rootDir, 'pages', 'app.vue')

    expect(await transform('import { Foo } from \'#components\'', ignoredFile)).toBeUndefined()
    expect(await transform('', `${ignoredFile}?nuxt_component=async`)).toBeUndefined()
    expect(await transform('import { Foo } from \'#components\'', includedFile)).toContain('Foo.vue')
    expect(await transform('', `${includedFile}?nuxt_component=async`)).toContain('defineAsyncComponent')
  })

  it('should correctly resolve client-only components', async () => {
    const transform = createTransformer([
      createComponent('Foo', { mode: 'client' }),
    ])

    const code = await transform('import { Foo, LazyFoo } from \'#components\'', '/app.vue')
    expect(code).toMatchInlineSnapshot(`
      "
      import Foo from '/Foo.vue?nuxt_component=client&nuxt_component_name=Foo&nuxt_component_export=default';
      import LazyFoo from '/Foo.vue?nuxt_component=client,async&nuxt_component_name=Foo&nuxt_component_export=default';
      "
    `)

    expect(await transform('', '/Foo.vue?nuxt_component=client&nuxt_component_name=Foo&nuxt_component_export=default')).toMatchInlineSnapshot(`
      "import { default as __component } from "/Foo.vue";
      import { createClientOnly } from "#app/components/client-only"
      export default createClientOnly(__component)"
    `)
    expect(await transform('', '/Foo.vue?nuxt_component=client,async&nuxt_component_name=Foo&nuxt_component_export=default')).toMatchInlineSnapshot(`
      "import { defineAsyncComponent } from "vue"
      import { createClientOnly } from "#app/components/client-only"
      export default defineAsyncComponent(() => import("/Foo.vue").then(r => createClientOnly(r["default"] || r.default || r)))"
    `)
    expect(await transform('', '/Foo.vue?nuxt_component=client,async&nuxt_component_name=Foo&nuxt_component_export=Foo')).toMatchInlineSnapshot(`
      "import { defineAsyncComponent } from "vue"
      import { createClientOnly } from "#app/components/client-only"
      export const Foo = defineAsyncComponent(() => import("/Foo.vue").then(r => createClientOnly(r["Foo"] || r.default || r)))"
    `)
  })

  it('should not wrap paired .server/.client components in createServerComponent on server', async () => {
    const components = [
      createComponent('Paired', { filePath: '/Paired.server.vue', mode: 'server' }),
      createComponent('Paired', { filePath: '/Paired.client.vue', mode: 'client' }),
      createComponent('Standalone', { filePath: '/Standalone.server.vue', mode: 'server' }),
      createComponent('StandaloneIsland', { filePath: '/StandaloneIsland.island.vue', mode: 'server', island: true }),
      createComponent('PairedIsland', { filePath: '/PairedIsland.island.vue', mode: 'server', island: true }),
      createComponent('PairedIsland', { filePath: '/PairedIsland.client.vue', mode: 'client' }),
    ]

    const serverTransform = createTransformer(components, 'server')
    const serverCode = await serverTransform(`import { Paired, LazyPaired, Standalone, LazyStandalone, StandaloneIsland, LazyStandaloneIsland, PairedIsland, LazyPairedIsland } from '#components'`, '/app.vue')
    expect(serverCode).toContain(`import Paired from '/Paired.server.vue';`)
    expect(serverCode).toContain(`import LazyPaired from '/Paired.server.vue?nuxt_component=async&nuxt_component_name=Paired&nuxt_component_export=default';`)
    expect(serverCode).toContain(`import Standalone from '/Standalone.server.vue?nuxt_component=server&nuxt_component_name=Standalone&nuxt_component_export=default';`)
    expect(serverCode).toContain(`import LazyStandalone from '/Standalone.server.vue?nuxt_component=server,async&nuxt_component_name=Standalone&nuxt_component_export=default';`)
    expect(serverCode).toContain(`import StandaloneIsland from '/StandaloneIsland.island.vue?nuxt_component=server&nuxt_component_name=StandaloneIsland&nuxt_component_export=default';`)
    expect(serverCode).toContain(`import LazyStandaloneIsland from '/StandaloneIsland.island.vue?nuxt_component=server,async&nuxt_component_name=StandaloneIsland&nuxt_component_export=default';`)
    expect(serverCode).toContain(`import PairedIsland from '/PairedIsland.island.vue';`)
    expect(serverCode).toContain(`import LazyPairedIsland from '/PairedIsland.island.vue?nuxt_component=async&nuxt_component_name=PairedIsland&nuxt_component_export=default';`)

    expect(await serverTransform('', '/Paired.server.vue?nuxt_component=async&nuxt_component_name=Paired&nuxt_component_export=default')).toContain('defineAsyncComponent')
    expect(await serverTransform('', '/Standalone.server.vue?nuxt_component=server&nuxt_component_name=Standalone&nuxt_component_export=default')).toContain('createServerComponent("Standalone")')
    expect(await serverTransform('', '/StandaloneIsland.island.vue?nuxt_component=server&nuxt_component_name=StandaloneIsland&nuxt_component_export=default')).toContain('createServerComponent("StandaloneIsland")')

    const clientTransform = createTransformer(components, 'client')
    const clientCode = await clientTransform(`import { Paired, LazyPaired, Standalone, LazyStandalone, StandaloneIsland, LazyStandaloneIsland, PairedIsland, LazyPairedIsland } from '#components'`, '/app.vue')
    expect(clientCode).toContain(`import Paired from '/Paired.client.vue?nuxt_component=client&nuxt_component_name=Paired&nuxt_component_export=default';`)
    expect(clientCode).toContain(`import LazyPaired from '/Paired.client.vue?nuxt_component=client,async&nuxt_component_name=Paired&nuxt_component_export=default';`)
    expect(clientCode).toContain(`import Standalone from '/Standalone.server.vue?nuxt_component=server&nuxt_component_name=Standalone&nuxt_component_export=default';`)
    expect(clientCode).toContain(`import LazyStandalone from '/Standalone.server.vue?nuxt_component=server,async&nuxt_component_name=Standalone&nuxt_component_export=default';`)
    expect(clientCode).toContain(`import StandaloneIsland from '/StandaloneIsland.island.vue?nuxt_component=server&nuxt_component_name=StandaloneIsland&nuxt_component_export=default';`)
    expect(clientCode).toContain(`import LazyStandaloneIsland from '/StandaloneIsland.island.vue?nuxt_component=server,async&nuxt_component_name=StandaloneIsland&nuxt_component_export=default';`)
    expect(clientCode).toContain(`import PairedIsland from '/PairedIsland.client.vue?nuxt_component=client&nuxt_component_name=PairedIsland&nuxt_component_export=default';`)
    expect(clientCode).toContain(`import LazyPairedIsland from '/PairedIsland.client.vue?nuxt_component=client,async&nuxt_component_name=PairedIsland&nuxt_component_export=default';`)
    expect(await clientTransform('', '/Paired.client.vue?nuxt_component=client&nuxt_component_name=Paired&nuxt_component_export=default')).toContain('createClientOnly')
  })
})

const repoRoot = await findWorkspaceDir()

function createTransformer (components: Component[], mode: 'client' | 'server' | 'all' = 'all', ignored: string[] = []) {
  const rootDir = fileURLToPath(new URL('./package-fixture/root/', import.meta.url))
  const stubNuxt = {
    _ignore: ignore().add(ignored),
    options: {
      rootDir,
      buildDir: join(rootDir, '.nuxt'),
      sourcemap: {
        server: false,
        client: false,
      },
      _layers: [],
    },
  } as unknown as Nuxt
  const plugins = TransformPlugin(stubNuxt, {
    mode,
    getComponents: m => (m && m !== 'all')
      ? components.filter(c => c.mode === m || c.mode === 'all' || (c.mode === 'server' && !components.some(other => other.mode !== 'server' && other.pascalName === c.pascalName)))
      : components,
    serverComponentRuntime: '<repo>/nuxt/src/components/runtime/server-component',
  }).vite()

  return async (code: string, id: string) => {
    let transformResult: string | undefined
    for (const plugin of plugins as any[]) {
      const result = await plugin.transform.handler(transformResult || code, id)
      transformResult = (typeof result === 'string' ? result : result?.code) || transformResult
    }
    return transformResult?.replaceAll(normalize(repoRoot), '<repo>/')
  }
}

function createComponent (pascalName: string, options: Partial<Component> = {}) {
  return {
    filePath: `/${pascalName}.vue`,
    pascalName,
    export: 'default',
    chunkName: `components/${pascalName.toLowerCase()}`,
    kebabName: kebabCase(pascalName),
    mode: 'all',
    prefetch: false,
    preload: false,
    shortPath: `components/${pascalName}.vue`,
    ...options,
  } satisfies Component
}
