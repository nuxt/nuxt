import type { NuxtSSRContext } from '#app/types'
import { rendererDiagnostics } from './diagnostics'

export function detectClientScriptReliance (ssrContext: NuxtSSRContext): string[] {
  const reasons: string[] = []
  if (ssrContext['~lazyHydratedModules']?.size) {
    reasons.push('it uses lazy hydration strategies, which require client-side JavaScript to hydrate')
  }
  return reasons
}

const warnedPaths = new Set<string>()

export function warnNoScriptsClientReliance (ssrContext: NuxtSSRContext, path: string): void {
  if (warnedPaths.has(path)) { return }
  const reasons = detectClientScriptReliance(ssrContext)
  if (!reasons.length) { return }
  warnedPaths.add(path)
  rendererDiagnostics.NUXT_E8007({ path, reasons: reasons.join('\n  - ') })
}
