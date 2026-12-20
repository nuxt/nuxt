export interface CspViolationDetail {
  effectiveDirective: string
  blockedURI: string
  sourceFile?: string
  lineNumber?: number
  columnNumber?: number
  disposition?: string
}

export function getCspViolationHint (violation: CspViolationDetail): string {
  const directive = violation.effectiveDirective || 'default-src'
  const blocked = violation.blockedURI || 'inline'
  if (blocked === 'inline') {
    if (directive.startsWith('script-src')) {
      return 'Move inline scripts to `useHead({ script: [...] })` or attach the nonce from `useCspNonce()`.'
    }
    if (directive.startsWith('style-src')) {
      return 'Move inline styles to `useHead({ style: [...] })` or attach the nonce from `useCspNonce()`.'
    }
    return `Review \`csp.directives['${directive}']\` in \`nuxt.config.ts\`.`
  }
  if (blocked === 'eval') {
    return `Avoid \`eval()\`/\`new Function()\` or add \`"'unsafe-eval'"\` to \`csp.directives['${directive}']\` in \`nuxt.config.ts\`.`
  }
  if (blocked === 'wasm-eval') {
    return `Avoid runtime WebAssembly compilation or add \`"'wasm-unsafe-eval'"\` to \`csp.directives['${directive}']\` in \`nuxt.config.ts\`.`
  }
  if (blocked === 'data' || blocked === 'blob' || blocked === 'data:' || blocked === 'blob:') {
    const scheme = blocked.endsWith(':') ? blocked : `${blocked}:`
    return `Add \`'${scheme}'\` to \`csp.directives['${directive}']\` in \`nuxt.config.ts\`.`
  }
  let source = blocked
  try {
    const parsed = new URL(blocked)
    source = (parsed.protocol === 'http:' || parsed.protocol === 'https:') ? parsed.origin : parsed.protocol
  } catch {
    // keep raw value when not a full URL
  }
  return `Add \`'${source}'\` to \`csp.directives['${directive}']\` in \`nuxt.config.ts\`.`
}

export function getCspViolationLocation (violation: CspViolationDetail): string | undefined {
  if (!violation.sourceFile) { return }
  return `${violation.sourceFile}${violation.lineNumber ? `:${violation.lineNumber}${violation.columnNumber ? `:${violation.columnNumber}` : ''}` : ''}`
}

export function formatCspViolation (violation: CspViolationDetail): string {
  const directive = violation.effectiveDirective || 'default-src'
  const blocked = violation.blockedURI || 'inline'
  const location = getCspViolationLocation(violation)
  const mode = violation.disposition === 'report' ? ' [report-only]' : ''
  return `[nuxt:csp]${mode} Blocked by \`${directive}\`: ${blocked}${location ? ` (${location})` : ''}. ${getCspViolationHint(violation)}`
}
