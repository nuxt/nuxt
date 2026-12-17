import { createUnplugin } from 'unplugin'
import { transformPageComponent } from 'vue-router/unplugin'
import { isScannablePageFile } from '../page-meta-extraction.ts'

interface DefinePagePluginOptions {
  isPage?: (file: string) => boolean
  sourcemap?: boolean
}

/**
 * Removes the `definePage()` call of a page before Vue compiles it. The values of the call are
 * read at scan time by `getDefinePageInfo()`.
 */
export const DefinePagePlugin = (options: DefinePagePluginOptions = {}) => createUnplugin(() => ({
  name: 'nuxt:define-page',
  enforce: 'pre',
  transform: {
    filter: {
      code: { include: [/\bdefinePage\s*\(/] },
    },
    handler (code, id) {
      const file = id.replace(/\?.*$/, '')
      if (!isScannablePageFile(file) || !options.isPage?.(file)) { return }
      return transformPageComponent(code, file, { sourcemap: options.sourcemap })
    },
  },
}))
