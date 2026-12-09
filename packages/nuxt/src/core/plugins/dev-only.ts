import { generateTransform, rolldownString } from 'rolldown-string'
import { createUnplugin } from 'unplugin'
import type { ElementNode, TemplateChildNode } from '@vue/compiler-core'
import { VUE_TEMPLATE_ID_FILTER } from '../utils/index.ts'

const DEVONLY_TAG_RE = /<(?:dev-only|DevOnly|lazy-dev-only|LazyDevOnly)[\s/>]/
const DEVONLY_TAGS = new Set(['dev-only', 'DevOnly', 'lazy-dev-only', 'LazyDevOnly'])
const TEMPLATE_OPEN_RE = /^<template(?:\s(?:[^>"']|"[^"]*"|'[^']*')*)?>/
const TEMPLATE_CLOSE_RE = /<\/template\s*>$/i
const TEMPLATE_REQUEST_RE = /[?&]vue&type=template\b/
const TEMPLATE_LANG_RE = /[?&]lang=([^&]+)/

export interface DevOnlyPluginOptions {
  getDelimiters?: () => [string, string] | undefined
}

let parseSFC: typeof import('vue/compiler-sfc').parse | undefined

function isFallbackTemplate (node: TemplateChildNode): node is ElementNode {
  if (node.type !== 1 || node.tag !== 'template') { return false }
  return node.props.some((prop) => {
    if (prop.type === 6) { return prop.name === 'fallback' }
    return prop.type === 7 && prop.name === 'slot' && prop.arg?.type === 4 && prop.arg.isStatic && prop.arg.content === 'fallback'
  })
}

export const DevOnlyPlugin = (options?: DevOnlyPluginOptions) => createUnplugin(() => {
  return {
    name: 'nuxt:server-devonly:transform',
    enforce: 'pre',
    transform: {
      filter: {
        id: { include: VUE_TEMPLATE_ID_FILTER },
        code: { include: DEVONLY_TAG_RE },
      },
      async handler (code, id, meta?: unknown) {
        const isTemplateRequest = TEMPLATE_REQUEST_RE.test(id)
        if (isTemplateRequest) {
          const lang = TEMPLATE_LANG_RE.exec(id)?.[1]
          if (lang && lang !== 'html') { return }
        }

        parseSFC ??= (await import('vue/compiler-sfc')).parse
        const prefix = isTemplateRequest ? '<template>' : ''
        const source = isTemplateRequest ? `${prefix}${code}</template>` : code
        const delimiters = options?.getDelimiters?.()
        const template = parseSFC(source, {
          sourceMap: false,
          templateParseOptions: delimiters ? { delimiters } : undefined,
        }).descriptor.template
        if (!template?.ast || (template.lang && template.lang !== 'html')) { return }

        const s = rolldownString(code, id, meta)
        const walk = (nodes: TemplateChildNode[]) => {
          for (const node of nodes) {
            if (node.type !== 1) { continue }
            const element = node as ElementNode
            if (element.tagType !== 1 || !DEVONLY_TAGS.has(element.tag)) {
              walk(element.children)
              continue
            }
            const start = element.loc.start.offset - prefix.length
            const end = element.loc.end.offset - prefix.length
            const fallback = element.children.find(isFallbackTemplate)
            if (!fallback || fallback.isSelfClosing) {
              s.remove(start, end)
              continue
            }
            const openTag = fallback.loc.source.match(TEMPLATE_OPEN_RE)?.[0]
            const closeTag = fallback.loc.source.match(TEMPLATE_CLOSE_RE)?.[0]
            if (!openTag || !closeTag) { continue }
            const contentStart = fallback.loc.start.offset - prefix.length + openTag.length
            const contentEnd = fallback.loc.end.offset - prefix.length - closeTag.length
            s.remove(start, contentStart)
            s.remove(contentEnd, end)
            walk(fallback.children)
          }
        }
        walk(template.ast.children)
        return generateTransform(s, id)
      },
    },
  }
})
