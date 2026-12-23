import { createUnplugin } from 'unplugin'
import { generateTransform, rolldownString } from 'rolldown-string'
import { normalize, relative } from 'pathe'
import { genImport } from 'knitwork'
import { headDiagnostics } from '@nuxt/kit/internal'
import { link } from 'clickable-path'
import escapeStringRegexp from 'escape-string-regexp'
import { JS_ID_RE, VUE_NON_SCRIPT_BLOCK_RE, VUE_SCRIPT_ID_FILTER } from '../../core/utils/index.ts'
import { parseModule } from '../../core/utils/parse.ts'
import { distDir } from '../../dirs.ts'

const DIST_DIR_RE = new RegExp('^' + escapeStringRegexp(normalize(distDir)).replace(/\//g, '[\\\\/]'))

interface UnheadImportsPluginOptions {
  rootDir: string
}

interface ParsedImportSpecifier {
  imported: string | undefined
  local: string
}

const UNHEAD_LIB_RE = /node_modules[/\\](?:@unhead[/\\][^/\\]+|unhead)[/\\]/
const NUXT_HEAD_RE = /node_modules[/\\]nuxt[/\\]dist[/\\]head[/\\]runtime[/\\]/

export const UNHEAD_EAGER_TRANSFORM_ID_FILTER = {
  include: [...VUE_SCRIPT_ID_FILTER, JS_ID_RE],
  exclude: [VUE_NON_SCRIPT_BLOCK_RE, DIST_DIR_RE, UNHEAD_LIB_RE, NUXT_HEAD_RE],
}

const UNHEAD_TRANSFORM_ID_FILTER = {
  include: UNHEAD_EAGER_TRANSFORM_ID_FILTER.include,
  exclude: [...UNHEAD_EAGER_TRANSFORM_ID_FILTER.exclude, /^virtual:/],
}

function toImports (specifiers: ParsedImportSpecifier[]) {
  return specifiers.map((specifier) => {
    const isNamedImport = specifier.imported && specifier.imported !== specifier.local
    return isNamedImport ? `${specifier.imported} as ${specifier.local}` : specifier.local
  })
}

const UnheadVue = '@unhead/vue'
const UnheadVueRE = /@unhead\/vue/

/**
 * To use composable in an async context we need to pass Nuxt context to the Unhead composables.
 *
 * We swap imports from @unhead/vue to #app/composables/head and warn users for type safety.
 */
export const UnheadImportsPlugin = (options: UnheadImportsPluginOptions) => createUnplugin(() => {
  return {
    name: 'nuxt:head:unhead-imports',
    enforce: 'post',
    transform: {
      filter: {
        id: UNHEAD_TRANSFORM_ID_FILTER,
        code: { include: UnheadVueRE },
      },
      async handler (code, id, meta?: unknown) {
        const parsed = parseModule(code, id)
        const unheadSpecifiers: ParsedImportSpecifier[] = []
        const headSpecifiers: ParsedImportSpecifier[] = []
        const rangesToRemove: Array<[number, number]> = []

        for (const imp of parsed.module.staticImports) {
          const source = imp.moduleRequest.value
          if (source !== UnheadVue && source !== '#app/composables/head') {
            continue
          }
          const target = source === UnheadVue ? unheadSpecifiers : headSpecifiers
          for (const entry of imp.entries) {
            target.push({
              imported: entry.importName.kind === 'Name' ? entry.importName.name ?? undefined : undefined,
              local: entry.localName.value,
            })
          }
          rangesToRemove.push([imp.start, imp.end])
        }

        if (!rangesToRemove.length) {
          return
        }

        const s = rolldownString(code, id, meta)
        for (let i = 0; i < rangesToRemove.length; i++) {
          const [start, end] = rangesToRemove[i]!
          s.remove(start, end)
        }

        if (!unheadSpecifiers.length && !headSpecifiers.length) {
          return generateTransform(s, id)
        }

        const { unheadVueComposablesImports } = await import('@unhead/vue')
        const composablesFromUnhead = unheadSpecifiers.filter(specifier => specifier.imported && unheadVueComposablesImports[UnheadVue].includes(specifier.imported))
        const unheadOnlySpecifiers = unheadSpecifiers.filter(specifier => !specifier.imported || !unheadVueComposablesImports[UnheadVue].includes(specifier.imported))
        if (composablesFromUnhead.length) {
          // warn if user has imported from @unhead/vue themselves
          if (!normalize(id).includes('node_modules')) {
            headDiagnostics.NUXT_B6001({ module: UnheadVue, file: link(normalize(id), { cwd: options.rootDir, formatter: absolute => `./${relative(normalize(options.rootDir), absolute)}` }) })
          }
        }
        const importsToAddFromHead = [...composablesFromUnhead, ...headSpecifiers]
        if (importsToAddFromHead.length) {
          s.prepend(`${genImport('#app/composables/head', toImports(importsToAddFromHead))}\n`)
        }
        if (unheadOnlySpecifiers.length) {
          s.prepend(`${genImport(UnheadVue, toImports(unheadOnlySpecifiers))}\n`)
        }

        return generateTransform(s, id)
      },
    },
  }
})
