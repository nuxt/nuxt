import type { HeadPlugin } from 'unhead/types'

const JS_MIME_TYPES = new Set([
  'application/ecmascript',
  'application/javascript',
  'application/x-ecmascript',
  'application/x-javascript',
  'text/ecmascript',
  'text/javascript',
  'text/javascript1.0',
  'text/javascript1.1',
  'text/javascript1.2',
  'text/javascript1.3',
  'text/javascript1.4',
  'text/javascript1.5',
  'text/jscript',
  'text/livescript',
  'text/x-ecmascript',
  'text/x-javascript',
])

function isExecutableScriptType (type: unknown): boolean {
  if (type === undefined || type === null || type === '') {
    return true
  }
  const normalized = String(type).trim().toLowerCase().split(';')[0]!.trim()
  return normalized === ''
    || normalized === 'module'
    || normalized === 'importmap'
    || normalized === 'speculationrules'
    || JS_MIME_TYPES.has(normalized)
}

function isNonceableLink (props: Record<string, unknown>): boolean {
  const rel = typeof props.rel === 'string' ? props.rel.trim().toLowerCase() : ''
  if (!rel) { return false }
  const tokens = rel.split(/\s+/)
  if (tokens.includes('stylesheet') || tokens.includes('modulepreload')) {
    return true
  }
  if (tokens.includes('preload')) {
    const asAttr = typeof props.as === 'string' ? props.as.trim().toLowerCase() : ''
    return asAttr === 'script' || asAttr === 'style'
  }
  return false
}

export function cspClientNoncePlugin (): HeadPlugin {
  const meta = typeof document !== 'undefined'
    ? document.querySelector<HTMLMetaElement>('meta[property="csp-nonce"]')
    : null
  const nonce = meta?.nonce || meta?.getAttribute('nonce') || undefined

  return {
    key: 'nuxt:csp-nonce',
    hooks: nonce
      ? {
          'tags:afterResolve' (ctx) {
            for (const tag of ctx.tags) {
              if (tag.props.nonce !== undefined) { continue }
              if (tag.tag === 'style' || (tag.tag === 'script' && isExecutableScriptType(tag.props.type)) || (tag.tag === 'link' && isNonceableLink(tag.props))) {
                tag.props.nonce = nonce
              }
            }
          },
        }
      : {},
  }
}
