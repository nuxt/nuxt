import { parseNodeModulePath } from '@nuxt/kit/internal'

const VUE_COMPILER_MOCK_RE = /^(?:estree-walker|@babel\/parser|@vue\/compiler-(?:core|dom|ssr))$/
const VUE_COMPILER_MOCK_IMPORTERS = new Set(['vue', '@vue/server-renderer'])

/**
 * Replace Vue's internal compiler imports with a mock proxy when `vue.runtimeCompiler` is
 * disabled, without aliasing those packages globally for user or third-party server code.
 */
export function vueCompilerMockPlugin (mockProxy: string) {
  return {
    name: 'nuxt:vue-compiler-mock',
    resolveId: {
      order: 'pre' as const,
      filter: { id: VUE_COMPILER_MOCK_RE },
      handler (id: string, importer: string | undefined) {
        if (!importer || !VUE_COMPILER_MOCK_RE.test(id)) {
          return
        }
        const { name } = parseNodeModulePath(importer.split('?', 1)[0]!)
        if (name && VUE_COMPILER_MOCK_IMPORTERS.has(name)) {
          return mockProxy
        }
      },
    },
  }
}
