import type { RolldownString } from 'rolldown-string'
import { generateTransform, rolldownString } from 'rolldown-string'
import { createUnplugin } from 'unplugin'
import { genImport } from 'knitwork'

import { VUE_ID_RE, VUE_TEMPLATE_ID_FILTER } from '../../../core/utils/plugins.ts'
import { parseModule } from '../../../core/utils/parse.ts'

export const SSR_RUNTIME_MODULE = '#islands-v2/ssr/ssr-runtime'

const SSR_RUNTIME_HELPER_MODULES = new Map<string, string>([
  ['ssrRenderSlot', '#islands-v2/ssr/slot'],
  ['ssrRenderSlotInner', '#islands-v2/ssr/slot'],
  ['ssrRenderTeleport', '#islands-v2/ssr/teleport'],
  ['ssrRenderList', '#app/components/render-list'],
])

const DEFAULT_SSR_RUNTIME_MODULE = 'vue/server-renderer'

/**
 * Import each SSR helper from the module that implements it, rather than through
 * the islands runtime re-export, so components that only need Vue's helpers do
 * not pull the islands runtime into their module graph.
 */
export const IslandsSsrRuntimeImportPlugin = () => createUnplugin(() => {
  return {
    name: 'nuxt:islands-v2-ssr-runtime-import',
    enforce: 'post',
    transform: {
      filter: {
        id: { include: [VUE_ID_RE, ...VUE_TEMPLATE_ID_FILTER] },
        code: { include: SSR_RUNTIME_MODULE },
      },
      handler (code, id, meta?: unknown) {
        const parsed = parseModule(code, id)
        let s: RolldownString | undefined
        for (const declaration of parsed.module.staticImports) {
          if (declaration.moduleRequest.value !== SSR_RUNTIME_MODULE) {
            continue
          }
          const groups = new Map<string, Array<{ name: string, as: string }>>()
          let supported = true
          for (const entry of declaration.entries) {
            const name = entry.importName.name
            if (!name || entry.isType) {
              supported = false
              break
            }
            const source = SSR_RUNTIME_HELPER_MODULES.get(name) || DEFAULT_SSR_RUNTIME_MODULE
            let specifiers = groups.get(source)
            if (!specifiers) {
              specifiers = []
              groups.set(source, specifiers)
            }
            specifiers.push({ name, as: entry.localName.value! })
          }
          if (!supported) {
            continue
          }
          s ||= rolldownString(code, id, meta)
          const replacement = [...groups].map(([source, specifiers]) => genImport(source, specifiers)).join('\n')
          s.overwrite(declaration.start, declaration.end, replacement)
        }
        return generateTransform(s, id)
      },
    },
  }
})
