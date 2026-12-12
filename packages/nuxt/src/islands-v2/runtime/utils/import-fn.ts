import type { DefineComponent } from 'vue'
import { joinURL } from 'ufo'
import { renderDiagnostics } from '../../../app/diagnostics/render'

export type ImportFn = (src: string, exportName?: string) => Promise<DefineComponent>

export function createImportFn (table: Record<string, () => Promise<unknown>>): ImportFn {
  return async (src, exportName = 'default') => {
    if (Object.hasOwn(table, src)) {
      const mod = await table[src]!() as Record<string, unknown>
      return (mod[exportName] ?? mod.default ?? mod) as DefineComponent
    }

    throw renderDiagnostics.NUXT_E4027({ src })
  }
}

/**
 * Import function that loads each chunk from `source`, at the path the remote island response gave.
 * The paths must pass `isChunkPath` first,
 * or a remote server could make the host import any script.
 */
export function createRemoteImportFn (source: string, paths: Record<string, string>): ImportFn {
  return createImportFn(Object.fromEntries(Object.entries(paths).map(([chunk, path]) => [
    chunk,
    () => import(/* @vite-ignore */ joinURL(source, path)),
  ])))
}
