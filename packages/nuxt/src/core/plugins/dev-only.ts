import { generateTransform, rolldownString } from 'rolldown-string'
import { createUnplugin } from 'unplugin'
import { ELEMENT_NODE, parse } from 'ultrahtml'
import type { ElementNode, Node } from 'ultrahtml'
import { VUE_TEMPLATE_ID_FILTER } from '../utils/index.ts'

const DEVONLY_NAMES = new Set(['dev-only', 'DevOnly', 'lazy-dev-only', 'LazyDevOnly'])
// Matches any DevOnly opening tag (including self-closing `<DevOnly />`).
// Used only as a cheap pre-filter for whether the transform should run at all.
const DEVONLY_TAG_RE = /<(?:dev-only|DevOnly|lazy-dev-only|LazyDevOnly)[\s/>]/
const VUE_TEMPLATE_BLOCK_RE = /[?&]vue&type=template\b/
const MACRO_QUERY_RE = /[?&]macro=/

function isDevOnly (node: Node): node is ElementNode {
  return node.type === ELEMENT_NODE && DEVONLY_NAMES.has(node.name)
}

function findFallback (node: ElementNode): ElementNode | undefined {
  return node.children?.find((n): n is ElementNode => {
    if (n.type !== ELEMENT_NODE || n.name !== 'template') { return false }
    return 'fallback' in n.attributes || '#fallback' in n.attributes || 'v-slot:fallback' in n.attributes
  })
}

function elementRange (node: ElementNode, source: string): [number, number] | undefined {
  const start = node.loc?.[0]?.start
  const end = node.loc?.[1]?.end
  if (start === undefined || end === undefined || start > end) { return undefined }
  // Self-closing tags repeat the same range for both loc entries; otherwise
  // the second entry must be a real closing tag, so parser-recovery artefacts
  // (e.g. unclosed tags) are never rewritten.
  if (start !== node.loc[1].start && !source.startsWith('</', node.loc[1].start)) { return undefined }
  return [start, end]
}

/**
 * Remove `<DevOnly>` elements from a template source string, replacing each
 * one with its `#fallback` content (if any). The source is parsed as HTML, so
 * nesting, HTML comments and `<script>`/`<style>` strings are handled by the
 * parser instead of a regex: a `<DevOnly>` inside a comment or a script string
 * is never an element node and is left untouched.
 */
function transformTemplateSource (source: string): string {
  const ast = parse(source)
  const replacements: Array<{ start: number, end: number, text: string }> = []
  const walk = (nodes: Node[]): void => {
    for (const node of nodes) {
      if (node.type !== ELEMENT_NODE) { continue }
      if (isDevOnly(node)) {
        const range = elementRange(node, source)
        if (!range) { continue }
        const fallback = findFallback(node)
        let replacement = ''
        if (fallback?.loc) {
          const innerStart = fallback.loc[0].end
          const innerEnd = fallback.loc[1].start
          if (innerStart <= innerEnd) {
            // Recurse so a `<DevOnly>` nested inside fallback content is
            // stripped as well (its own fallback is kept).
            replacement = transformTemplateSource(source.slice(innerStart, innerEnd))
          }
        }
        replacements.push({ start: range[0], end: range[1], text: replacement })
        // Do not recurse into the removed element itself.
        continue
      }
      if (node.children?.length) { walk(node.children) }
    }
  }
  walk(ast.children)
  if (!replacements.length) { return source }
  let result = source
  for (const { start, end, text } of replacements.sort((a, b) => b.start - a.start)) {
    result = result.slice(0, start) + text + result.slice(end)
  }
  return result
}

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
        // Macro requests carry JS, not template HTML.
        if (MACRO_QUERY_RE.test(id)) { return null }
        // Template block requests (`?vue&type=template`) already contain
        // only the template markup, so transform the whole code.
        if (VUE_TEMPLATE_BLOCK_RE.test(id)) {
          const transformed = transformTemplateSource(code)
          if (transformed === code) { return null }
          const s = rolldownString(code, id, meta)
          s.overwrite(0, code.length, transformed)
          return generateTransform(s, id)
        }
        // Whole `.vue` files: only transform inside the top-level
        // `<template>` block, so `<script>`/`<style>` content (including
        // strings that look like `<DevOnly>` tags) is never touched.
        const ast = parse(code)
        const template = ast.children.find((n): n is ElementNode => n.type === ELEMENT_NODE && n.name === 'template')
        if (!template || !template.loc) { return null }
        // Only HTML templates; other template languages (e.g. pug) are not
        // HTML and must not be parsed as such.
        const lang = template.attributes?.lang
        if (lang && lang !== 'html') { return null }
        const start = template.loc[0].end
        const end = template.loc[1].start
        const inner = code.slice(start, end)
        const transformed = transformTemplateSource(inner)
        if (transformed === inner) { return null }
        const s = rolldownString(code, id, meta)
        s.overwrite(start, end, transformed)
        return generateTransform(s, id)
      },
    },
  }
})
