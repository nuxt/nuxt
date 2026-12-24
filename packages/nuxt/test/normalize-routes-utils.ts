import { genArrayFromRaw } from 'knitwork'
import type { NuxtPage } from 'nuxt/schema'
import { normalizeRouteEntries } from '../src/pages/utils.ts'
import type { NormalizeRoutesOptions, NormalizedRouteEntry } from '../src/pages/utils.ts'

function serializeRouteEntries (entries: NormalizedRouteEntry[]): string {
  return genArrayFromRaw(entries.map(({ route, children }) => children ? { ...route, children: serializeRouteEntries(children) } : route))
}

/** The route records of `routes` serialized as code, with the imports they need. */
export function normalizeRoutes (routes: NuxtPage[], metaImports: Set<string> = new Set(), options: NormalizeRoutesOptions): { imports: Set<string>, routes: string } {
  return {
    imports: metaImports,
    routes: serializeRouteEntries(normalizeRouteEntries(routes, metaImports, options)),
  }
}
