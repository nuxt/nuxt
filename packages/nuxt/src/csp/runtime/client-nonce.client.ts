import type { HeadPlugin } from 'unhead/types'
import { getNonceableLinkKind, isExecutableScriptType, readCspNonceMeta } from './tags'

export function cspClientNoncePlugin (): HeadPlugin {
  const nonce = readCspNonceMeta()

  return {
    key: 'nuxt:csp-nonce',
    hooks: nonce
      ? {
          'tags:afterResolve' (ctx) {
            for (const tag of ctx.tags) {
              if (tag.props.nonce !== undefined) { continue }
              if (tag.tag === 'style' || (tag.tag === 'script' && isExecutableScriptType(tag.props.type)) || (tag.tag === 'link' && getNonceableLinkKind(tag.props))) {
                tag.props.nonce = nonce
              }
            }
          },
        }
      : {},
  }
}
