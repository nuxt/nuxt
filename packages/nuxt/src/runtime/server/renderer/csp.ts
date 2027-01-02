import type { CompiledCSP } from '@nuxt/schema'
import type { HeadTag } from 'unhead/types'
import type { NuxtSSRContext } from '#app/types'
import { NUXT_CSP_POLICY } from 'nuxt/internal/renderer-config'
import { isExecutableScriptType, stampNonce } from '../../../csp/runtime/tags'
import type { NuxtRequestState, RendererEvent, RendererRouteRules } from './runtime'

const SCRIPT_PLACEHOLDER = '\'nuxt-script\''
const STYLE_PLACEHOLDER = '\'nuxt-style\''
const CHARSET_META_RE = /<meta(?:[^"'>]|"[^"]*"|'[^']*')*?\scharset\s*=[^>]*>/i
const CLOSE_TAG_RE = { script: /<\/script/gi, style: /<\/style/gi }
const INLINE_SCRIPT_RE = /<script[^>]*>([\s\S]+?)<\/script>/gi
const NEWLINE_RE = /\r\n?/g
const CACHE_HEADER_RE = /(?:cache|surrogate)-control$/i
const STORED_RE = /(?:max-?age|stale-while-revalidate|stale-if-error)="?0*[1-9]|^(?!.*max-?age).*\bpublic\b/i
const NOT_STORED_RE = /\b(?:private|no-store)\b(?!=)/i

/** The policy of the static error page, which has an inline style and loads nothing. */
export const STATIC_ERROR_CSP = 'default-src \'none\'; style-src \'unsafe-inline\''

export interface CspRenderState {
  /** The nonce of the response, or `undefined` when its policy lists the hashes of inline scripts and styles instead. */
  nonce?: string
  inline: { script: string[], style: string[] }
}

const toBase64 = (bytes: Uint8Array) => btoa(String.fromCharCode(...bytes))

async function hashContent (content: string): Promise<string> {
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(content.replace(NEWLINE_RE, '\n')))
  return `'sha256-${toBase64(new Uint8Array(digest))}'`
}

/** Allow the inline scripts of markup the renderer adds to the head itself. */
export function allowInlineScripts (state: CspRenderState, html: string): void {
  for (const [, content] of html.matchAll(INLINE_SCRIPT_RE)) {
    state.inline.script.push(content!)
  }
}

/** Stamp the tags of a head entry pushed while streaming, which unhead sends without resolving its tags. */
function stampStreamInput (input: any, nonce: string): any {
  if (!input || typeof input !== 'object') { return input }
  const stamped = { ...input }
  for (const tag of ['script', 'style', 'link']) {
    if (Array.isArray(input[tag])) {
      stamped[tag] = input[tag].map((item: unknown) => {
        if (!item || (typeof item === 'string' && tag === 'link')) { return item }
        const props = typeof item === 'string' ? { innerHTML: item } : { ...item as object }
        stampNonce(tag, props, nonce)
        return props
      })
    }
  }
  return stamped
}

/** Whether the response can be stored and sent again, by Nuxt or by a CDN, which rules out a nonce. */
export function isStoredResponse (event: RendererEvent, routeOptions: RendererRouteRules): boolean {
  const { cache, isr, swr, headers } = routeOptions as RendererRouteRules & { swr?: unknown, headers?: Record<string, string> }
  return !!(import.meta.prerender || cache || isr || swr) || [...Object.entries(headers ?? {}), ...event.res.headers]
    .some(([name, value]) => CACHE_HEADER_RE.test(name) && STORED_RE.test(value) && !NOT_STORED_RE.test(value))
}

export function clearCspNonceIfStored (state: CspRenderState, event: RendererEvent, ssrContext: NuxtSSRContext, routeOptions: RendererRouteRules): void {
  if (state.nonce && isStoredResponse(event, routeOptions)) {
    state.nonce = undefined
    ssrContext['~cspNonce'] = undefined
  }
}

export function createCspRenderState (event: RendererEvent, ssrContext: NuxtSSRContext, routeOptions: RendererRouteRules): CspRenderState {
  const requestState: NuxtRequestState = (event.context as { nuxt?: NuxtRequestState }).nuxt ||= {}
  const nonce = NUXT_CSP_POLICY!.nonce && !isStoredResponse(event, routeOptions)
    // an error page rendered on the same event keeps the nonce of a policy that is already set
    ? requestState['~cspNonce'] ||= toBase64(crypto.getRandomValues(new Uint8Array(16)))
    : undefined
  const state: CspRenderState = { nonce, inline: { script: [], style: [] } }
  ssrContext['~cspNonce'] = nonce
  let hasNonceMeta = false

  ssrContext.head.use({
    key: 'nuxt:csp',
    hooks: {
      ...nonce && {
        'ssr:streamChunk' () {
          for (const entry of ssrContext.head.entries.values()) {
            const input = entry.input as unknown
            entry.input = (typeof input === 'function' ? () => stampStreamInput(input(), nonce) : stampStreamInput(input, nonce)) as typeof entry.input
          }
        },
      },
      'ssr:render' ({ tags }: { tags: HeadTag[] }) {
        const { nonce } = state
        for (const tag of tags) {
          if (nonce) {
            stampNonce(tag.tag, tag.props, nonce)
          } else if (tag.tag === 'style' || (tag.tag === 'script' && !tag.props.src && isExecutableScriptType(tag.props.type))) {
            state.inline[tag.tag].push(String(tag.textContent ?? tag.innerHTML ?? '').replace(CLOSE_TAG_RE[tag.tag], `<\\/${tag.tag}`))
          }
        }
        if (nonce && !hasNonceMeta) {
          hasNonceMeta = true
          const charset = tags.findIndex(tag => tag.tag === 'meta' && 'charset' in tag.props)
          tags.splice(charset + 1, 0, { tag: 'meta', props: { property: 'csp-nonce', nonce }, tagPosition: 'head', _p: -1 } as HeadTag)
        }
      },
    },
  })
  return state
}

/** Set the CSP header of a response, or add the policy of a prerendered page to `headTags`. */
export async function applyCsp (state: CspRenderState, event: RendererEvent, headTags: string): Promise<string> {
  const policy: CompiledCSP = NUXT_CSP_POLICY!
  const listHashes = async (contents: string[]) => (await Promise.all([...new Set(contents)].map(hashContent))).join(' ')
  const nonce = state.nonce && `'nonce-${state.nonce}'`
  const scripts = nonce || await listHashes(state.inline.script)
  const styles = nonce || await listHashes(state.inline.style)
  const fill = (template: string) => template.replace(SCRIPT_PLACEHOLDER, scripts).replace(STYLE_PLACEHOLDER, styles)
  if (import.meta.prerender) {
    if (!policy.meta) { return headTags }
    const meta = `<meta http-equiv="Content-Security-Policy" content="${fill(policy.meta)}">`
    return CHARSET_META_RE.test(headTags) ? headTags.replace(CHARSET_META_RE, charset => charset + meta) : meta + headTags
  }
  const { headers } = event.res
  const requestState = (event.context as { nuxt?: NuxtRequestState }).nuxt!
  // a policy the app set is kept, and one from a failed render on this event is not
  if (!headers.has(policy.headerName) || headers.get(policy.headerName) === requestState['~cspHeader']) {
    headers.set(policy.headerName, fill(state.nonce ? policy.nonce! : policy.hash))
    requestState['~cspHeader'] = headers.get(policy.headerName)!
  }
  return headTags
}
