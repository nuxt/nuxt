import { generateTransform, rolldownString } from 'rolldown-string'
import { createUnplugin } from 'unplugin'
import { parse } from 'vue/compiler-sfc'
import type { ElementNode, TemplateChildNode } from '@vue/compiler-core'
import { VUE_TEMPLATE_ID_FILTER } from '../utils/index.ts'

const DEVONLY_TAG_RE = /<(?:dev-only|DevOnly|lazy-dev-only|LazyDevOnly)(?=[\s/>])/
const DEVONLY_TAGS = new Set(['dev-only', 'DevOnly', 'lazy-dev-only', 'LazyDevOnly'])
const TEMPLATE_OPEN_RE = /^<template(?:\s(?:[^>"']|"[^"]*"|'[^']*')*)?>/

function isFallbackTemplate (node: TemplateChildNode): node is ElementNode {
  if (node.type !== 1 || node.tag !== 'template') { return false }
  return node.props.some((prop) => {
    if (prop.type === 6) { return prop.name === 'fallback' }
    return prop.type === 7 && prop.name === 'slot' && prop.arg?.type === 4 && prop.arg.isStatic && prop.arg.content === 'fallback'
  })
}

export const DevOnlyPlugin = (options: { delimiters?: [string, string] } = {}) => createUnplugin(() => {
  return {
    name: 'nuxt:server-devonly:transform',
    enforce: 'pre',
    transform: {
      filter: {
        id: { include: VUE_TEMPLATE_ID_FILTER },
        code: { include: DEVONLY_TAG_RE },
      },
      handler (code, id, meta?: unknown) {
        // Transform macro requests too; they share Vue's descriptor cache with the original component.
        const isTemplateRequest = /[?&]vue&type=template\b/.test(id)
        // Template block requests need an SFC wrapper for the parser.
        const prefix = isTemplateRequest ? '<template>' : ''
        const source = isTemplateRequest ? `${prefix}${code}</template>` : code
        const template = parse(source, { templateParseOptions: { delimiters: options.delimiters } }).descriptor.template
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
            const openTag = fallback?.loc.source.match(TEMPLATE_OPEN_RE)?.[0]
            if (!fallback || !openTag || fallback.isSelfClosing) {
              s.remove(start, end)
              continue
            }
            const contentStart = fallback.loc.start.offset - prefix.length + openTag.length
            const contentEnd = fallback.loc.start.offset - prefix.length + fallback.loc.source.lastIndexOf('</')
            // Keep the fallback contents, but remove the surrounding DevOnly and template tags.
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
