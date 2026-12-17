import { defu } from 'defu'
import { matchesOtherRules, withoutSharedCaching } from 'nuxt/internal/renderer/route-rule-readings'

export function evaluateRouteRulesMatcher (code: string): (path: string, method?: string) => Record<string, any> {
  const body = code.replace(/^import .*$/gm, '').replace('export default', 'return')
  return new Function('defu', 'matchesOtherRules', 'withoutSharedCaching', body)(defu, matchesOtherRules, withoutSharedCaching)
}
