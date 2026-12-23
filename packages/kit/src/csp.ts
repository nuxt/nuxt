import type { CSPSourceMap, Nuxt } from '@nuxt/schema'

import { useNuxt } from './context.ts'
import { registerModuleCspSources } from './internal/csp.ts'

/**
 * Append Content Security Policy sources required by a Nuxt module.
 *
 * Sources are merged at build time when CSP is enabled and ignored when CSP is disabled.
 * Directives explicitly disabled (`false`) or locked to `'none'` in user config are not widened.
 *
 * @example
 * ```ts
 * addCspSources({
 *   'img-src': ['https://images.example.com'],
 *   'font-src': ['https://fonts.gstatic.com'],
 * })
 * ```
 */
export function addCspSources (sources: CSPSourceMap, nuxt: Nuxt = useNuxt()): void {
  registerModuleCspSources(sources, nuxt)
}
