import type { HeadPlugin, HeadTag } from 'unhead/types'
import { readCspNonceMeta, stampNonce } from './tags'

const CLOSE_STYLE_RE = /<\/style/gi

/**
 * Lets the policy of the page allow the scripts and styles that are added to its head in the browser.
 * `hashesStyles` is whether the policy of a page without a nonce lists the hashes of its styles.
 */
export function cspHeadPlugin (hashesStyles: boolean): HeadPlugin {
  const nonce = readCspNonceMeta()
  if (nonce) {
    return {
      key: 'nuxt:csp',
      hooks: { 'tags:afterResolve' ({ tags }) { for (const tag of tags) { stampNonce(tag.tag, tag.props, nonce) } } },
    }
  }
  return {
    key: 'nuxt:csp',
    hooks: hashesStyles && 'adoptedStyleSheets' in document ? { 'tags:afterResolve': adoptLateStyles() } : {},
  }
}

/**
 * Without a nonce, a policy only allows the inline styles that are in the HTML of the page.
 * Others are applied as constructed stylesheets, which a policy does not restrict.
 */
function adoptLateStyles (): NonNullable<HeadPlugin['hooks']>['tags:afterResolve'] {
  const allowed = new Set(Array.from(document.querySelectorAll('style'), style => style.textContent))
  let sheets = new Map<string, CSSStyleSheet>()

  return (ctx) => {
    const next = new Map<string, CSSStyleSheet>()
    ctx.tags = ctx.tags.filter((tag: HeadTag) => {
      const css = tag.tag === 'style' ? String(tag.innerHTML || tag.textContent || '') : ''
      // adopted styles apply after the others, so those that follow one are adopted too
      if (!css || (!next.size && allowed.has(css.replace(CLOSE_STYLE_RE, '<\\/style')))) { return true }
      const media = String(tag.props.media ?? '')
      const key = `${media}\0${css}`
      let sheet = sheets.get(key)
      if (!sheet) {
        sheet = new CSSStyleSheet({ media })
        sheet.replaceSync(css)
      }
      next.delete(key)
      next.set(key, sheet)
      return false
    })
    const previous = new Set(sheets.values())
    document.adoptedStyleSheets = [...document.adoptedStyleSheets.filter(sheet => !previous.has(sheet)), ...next.values()]
    sheets = next
  }
}
