import { defineNuxtPlugin } from '#app/nuxt'
import { formatCspViolation } from './format-violation'
import type { CspViolationDetail } from './format-violation'

export default defineNuxtPlugin({
  name: 'nuxt:csp-dev-violations',
  setup () {
    if (typeof document === 'undefined' || import.meta.test) { return }

    const seen = new Set<string>()
    const hot = import.meta.hot

    document.addEventListener('securitypolicyviolation', (event) => {
      const detail: CspViolationDetail = {
        effectiveDirective: event.effectiveDirective || event.violatedDirective,
        blockedURI: event.blockedURI || 'inline',
        sourceFile: event.sourceFile || undefined,
        lineNumber: event.lineNumber || undefined,
        columnNumber: event.columnNumber || undefined,
        disposition: event.disposition || undefined,
      }
      const key = `${detail.effectiveDirective}|${detail.blockedURI}|${detail.sourceFile || ''}|${detail.lineNumber || 0}`
      if (seen.has(key)) { return }
      seen.add(key)

      const message = formatCspViolation(detail)
      console.warn(message)
      hot?.send('nuxt:csp:violation', detail)
    })
  },
})
