const JS_MIME_RE = /^(?:(?:application|text)\/(?:x-)?(?:ecma|java)script|text\/(?:javascript1\.[0-5]|jscript|livescript))$/
const ASCII_WHITESPACE_RE = /[\t\n\f\r ]+/

export function isExecutableScriptType (type: unknown): boolean {
  if (type === undefined || type === null) { return true }
  const essence = String(type).split(';', 1)[0]!.trim().toLowerCase()
  return !essence
    || essence === 'module'
    || essence === 'importmap'
    || essence === 'speculationrules'
    || JS_MIME_RE.test(essence)
}

export function getNonceableLinkKind (props: Record<string, unknown>): 'script' | 'style' | undefined {
  if (typeof props.rel !== 'string') { return }
  const rel = props.rel.toLowerCase().split(ASCII_WHITESPACE_RE)
  if (rel.includes('modulepreload')) { return 'script' }
  if (rel.includes('stylesheet')) { return 'style' }
  if (rel.includes('preload') && typeof props.as === 'string') {
    const as = props.as.trim().toLowerCase()
    if (as === 'script' || as === 'style') { return as }
  }
}

export function readCspNonceMeta (): string | undefined {
  const meta = typeof document !== 'undefined'
    ? document.querySelector<HTMLMetaElement>('meta[property="csp-nonce"]')
    : null
  return meta?.nonce || meta?.getAttribute('nonce') || undefined
}
