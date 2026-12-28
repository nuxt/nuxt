import { getServerAppHead } from '@nuxt/kit/internal'
import type { Nuxt } from '@nuxt/schema'
import { TemplateParamsPlugin } from 'unhead/plugins'
import { createHead, renderSSRHead } from 'unhead/server'
import type { SSRHeadPayload } from 'unhead/server'

const ESCAPES: Record<string, string> = {
  '&': '&amp;',
  '<': '&lt;',
  '>': '&gt;',
  '"': '&quot;',
}

function escapeAttr (value: string): string {
  return value.replace(/[&<>"]/g, c => ESCAPES[c]!)
}

function renderAttrs (attrs: Record<string, unknown>): string {
  let rendered = ''
  for (const key in attrs) {
    const value = attrs[key]
    if (value === undefined || value === null || value === false) { continue }
    rendered += value === true ? ` ${key}` : ` ${key}="${escapeAttr(String(value))}"`
  }
  return rendered
}

/**
 * Vite adds module scripts, stylesheets and the images of `meta` tags in the document to the
 * client build, unless they have the `vite-ignore` attribute, which it removes.
 */
function getDocumentHead (nuxt: Nuxt): Nuxt['options']['app']['head'] {
  const head = getServerAppHead(nuxt)
  const { meta = [], link = [], script = [] } = nuxt.options._serverHead || {}
  const serverTags = new Set<unknown>([...meta, ...link, ...script])
  const ignore = <T extends object>(tag: T): T => serverTags.has(tag) ? Object.assign({}, tag, { 'vite-ignore': true }) : tag
  return { ...head, meta: head.meta?.map(ignore), link: head.link?.map(ignore), script: head.script?.map(ignore) }
}

/**
 * Renders the payload and the head entries configured in `app.head`. Anything registered at runtime
 * (`useHead`, `definePageMeta`) is applied by unhead once the app mounts, so it is
 * intentionally absent from the static shell.
 */
function renderConfiguredHead (nuxt: Nuxt): SSRHeadPayload {
  const head = getDocumentHead(nuxt)
  const unhead = createHead({ disableDefaults: true, plugins: [TemplateParamsPlugin], init: [head] })
  unhead.push({ script: [renderPayload(nuxt)] }, { tagPosition: 'bodyClose', tagPriority: 'high' })

  // eslint-disable-next-line @typescript-eslint/no-deprecated
  return renderSSRHead(unhead, nuxt.options.unhead.renderSSRHeadOptions)
}

/**
 * The client reads `window.__NUXT__` for public runtime config and to decide whether
 * it is hydrating server-rendered markup.
 */
function renderPayload (nuxt: Nuxt): string {
  const payload = {
    serverRendered: false,
    config: {
      public: nuxt.options.runtimeConfig.public,
      app: nuxt.options.runtimeConfig.app,
    },
  }
  return `window.__NUXT__=${JSON.stringify(payload).replace(/</g, '\\u003C')}`
}

/**
 * Renders the SPA document.
 *
 * Only the app entry is linked: stylesheets, module preloads and the transforms of any
 * configured Vite plugin are added by Vite itself, which owns this document as an HTML
 * build input (and, in dev, transforms it on the way out).
 */
export function renderIndexHtml (nuxt: Nuxt, entry: string, spaLoadingTemplate = ''): string {
  const app = nuxt.options.app
  const rootAttrs = renderAttrs(app.rootAttrs as Record<string, unknown>)
  const teleport = app.teleportTag && app.teleportAttrs.id
    ? `<${app.teleportTag}${renderAttrs(app.teleportAttrs as Record<string, unknown>)}></${app.teleportTag}>`
    : ''

  const { headTags, bodyTags, bodyTagsOpen, htmlAttrs, bodyAttrs } = renderConfiguredHead(nuxt)

  // as in the nitro renderer, `within` renders the template as the root's content: vue
  // clears it on mount, so it needs no wrapper for the client to remove
  const loaderWithinRoot = nuxt.options.ssr === false && nuxt.options.experimental.spaLoadingTemplateLocation === 'within'

  const loader = spaLoadingTemplate && !loaderWithinRoot
    ? `<${app.spaLoaderTag}${renderAttrs(app.spaLoaderAttrs as Record<string, unknown>)}>${spaLoadingTemplate}</${app.spaLoaderTag}>`
    : ''

  // the marker vite's SSR convention (and nitro's own vite integration) renders into, so
  // that a server brought by a plugin can use this document as its template
  const root = nuxt.options.ssr === false ? (loaderWithinRoot ? spaLoadingTemplate : '') : '<!--ssr-outlet-->'

  const body = [
    bodyTagsOpen,
    `<${app.rootTag}${rootAttrs}>${root}</${app.rootTag}>`,
    loader,
    teleport,
    `<script type="module" src="${escapeAttr(entry)}"></script>`,
    bodyTags,
  ].join('')

  return [
    '<!DOCTYPE html>',
    `<html${htmlAttrs}>`,
    `<head>${headTags}</head>`,
    `<body${bodyAttrs}>${body}</body>`,
    '</html>',
  ].join('')
}
