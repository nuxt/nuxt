import type { DefineComponent } from 'vue'
import { joinURL } from 'ufo'
import { normalizeRemoteSource } from '#app/components/island-shared'
import { renderDiagnostics } from '../../../app/diagnostics/render'
import { PROTOTYPE_KEYS } from './marker-nonces'
import { isChunkPath } from './chunk-paths'

export type ImportFn = (src: string, exportName?: string) => Promise<DefineComponent>

export function createImportFn (table: Record<string, () => Promise<unknown>>): ImportFn {
  return async (src, exportName = 'default') => {
    if (Object.hasOwn(table, src) && !PROTOTYPE_KEYS.has(exportName)) {
      const mod = await table[src]!() as Record<string, unknown>
      if (mod && typeof mod === 'object') {
        if (Object.hasOwn(mod, exportName)) { return mod[exportName] as DefineComponent }
        if (Object.hasOwn(mod, 'default')) { return mod.default as DefineComponent }
      }
      return mod as DefineComponent
    }

    throw renderDiagnostics.NUXT_E4027({ src })
  }
}

/**
 * Create an import function that loads each chunk from `source`, at the path the remote response gave.
 * The paths must pass `isChunkPath` first, or a remote server could make the host import any script.
 */
export function createRemoteImportFn (source: string, paths: Record<string, string>): ImportFn {
  const normalizedSource = normalizeRemoteSource(source)
  if (!normalizedSource) {
    return createImportFn({})
  }
  return createImportFn(Object.fromEntries(
    Object.entries(paths)
      .filter(([chunk, path]) => !PROTOTYPE_KEYS.has(chunk) && isChunkPath(path))
      .map(([chunk, path]) => [
        chunk,
        () => import(/* webpackIgnore: true */ /* @vite-ignore */ joinURL(normalizedSource, path)),
      ]),
  ))
}
