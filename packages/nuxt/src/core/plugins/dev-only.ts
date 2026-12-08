import { generateTransform, rolldownString } from 'rolldown-string'
import { createUnplugin } from 'unplugin'
import { parse } from 'vue/compiler-sfc'
import type { ElementNode, TemplateChildNode } from '@vue/compiler-core'
import { VUE_TEMPLATE_ID_FILTER } from '../utils/index.ts'

const DEVONLY_TAG_RE = /<(?:dev-only|DevOnly|lazy-dev-only|LazyDevOnly)(?=[\s/>])/
const DEVONLY_TAGS = new Set(['dev-only', 'DevOnly', 'lazy-dev-only', 'LazyDevOnly'])
const TEMPLATE_OPEN_RE = /^<template(?:\s(?:[^>"']|"[^"]*"|'[^']*')*)?>/

export const DevOnlyPlugin = () => createUnplugin(() => {
  return {
    name: 'nuxt:server-devonly:transform',
    enforce: 'pre',
    transform: {
      filter: {
        id: { include: VUE_TEMPLATE_ID_FILTER },
        code: { include: DEVONLY_TAG_RE },
      },
      handler (code, id, meta?: unknown) {
        if (/[?&]macro=/.test(id)) { return }
        const isTemplateRequest = /[?&]vue&type=template\b/.test(id)
        const prefix = isTemplateRequest ? '<template>' : ''
        const source = isTemplateRequest ? `${prefix}${code}</template>` : code
        const template = parse(source).descriptor.template
        if (!template?.ast || (template.lang && template.lang !== 'html')) { return }

        const s = rolldownString(code, id, meta)
        const walk = (nodes: TemplateChildNode[]) => {
          for (const node of nodes) {
            if (node.type !== 1) { continue }
            const element = node as ElementNode
            if (!DEVONLY_TAGS.has(element.tag)) {
              walk(element.children)
              continue
            }
            const start = element.loc.start.offset - prefix.length
            const end = element.loc.end.offset - prefix.length
            const fallback = element.children.find((child): child is ElementNode => child.type === 1 && child.tag === 'template' && child.props.some(prop =>
              (prop.type === 6 && prop.name === 'fallback') || (prop.type === 7 && prop.name === 'slot' && prop.arg?.type === 4 && prop.arg.isStatic && prop.arg.content === 'fallback'),
            ))
            const openTag = fallback?.loc.source.match(TEMPLATE_OPEN_RE)?.[0]
            if (!fallback || !openTag || fallback.isSelfClosing) {
              s.remove(start, end)
              continue
            }
            const contentStart = fallback.loc.start.offset - prefix.length + openTag.length
            const contentEnd = fallback.loc.end.offset - prefix.length - '</template>'.length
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
