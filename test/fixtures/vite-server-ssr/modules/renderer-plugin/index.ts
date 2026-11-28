import { addRendererPlugin, addTypeTemplate, createResolver, defineNuxtModule } from '@nuxt/kit'

const ruleExtension = ['@nuxt/schema', 'nuxt/schema'].flatMap(module => [
  `declare module '${module}' {`,
  '  interface RouteRuleConfigExtensions {',
  '    rendererPlugin?: { scope?: string, label?: string }',
  '  }',
  '  interface AppRouteRulesExtensions {',
  '    rendererPlugin?: { scope?: string, label?: string }',
  '  }',
  '}',
])

export default defineNuxtModule({
  meta: { name: 'renderer-plugin' },
  setup () {
    addTypeTemplate({
      filename: 'types/renderer-plugin.d.ts',
      getContents: () => [...ruleExtension, 'export {}'].join('\n'),
    }, { nuxt: true, node: true })

    addRendererPlugin(createResolver(import.meta.url).resolve('./runtime/plugin'))
  },
})
