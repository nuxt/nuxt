const EXECUTABLE_TYPE_RE = /^(?:(?:application|text)\/(?:x-)?(?:ecma|java)script|module|importmap|speculationrules)?$/

export function isExecutableScriptType (type: unknown): boolean {
  return EXECUTABLE_TYPE_RE.test(String(type ?? '').split(';', 1)[0]!.trim().toLowerCase())
}

/** Set `nonce` on a style, a script that executes, or a link that loads either. */
export function stampNonce (tag: string, props: Record<string, any>, nonce: string): void {
  if (props.nonce !== undefined) { return }
  const rel = String(props.rel).toLowerCase().split(/\s+/)
  const as = String(props.as).trim().toLowerCase()
  if (tag === 'style'
    || (tag === 'script' && isExecutableScriptType(props.type))
    || (tag === 'link' && (rel.includes('stylesheet') || rel.includes('modulepreload') || (rel.includes('preload') && (as === 'script' || as === 'style'))))) {
    props.nonce = nonce
  }
}

export function readCspNonceMeta (): string | undefined {
  if (typeof document === 'undefined') { return }
  const meta = document.querySelector<HTMLMetaElement>('meta[property="csp-nonce"]')
  return meta?.nonce || meta?.getAttribute('nonce') || undefined
}
