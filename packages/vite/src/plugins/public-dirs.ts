import { existsSync } from 'node:fs'
import { getLayerDirectories, tryUseNitro, tryUseNuxt } from '@nuxt/kit'
import { joinURL, withLeadingSlash, withTrailingSlash } from 'ufo'
import { dirname, relative } from 'pathe'
import { generateTransform, rolldownString } from 'rolldown-string'
import jsTokens from 'js-tokens'
import type { Token } from 'js-tokens'
import type { Plugin } from 'vite'

import { isInlineStyleId } from '../utils/inline-styles.ts'

const PREFIX = '\0virtual:public?'
const PREFIX_RE = /^\0virtual:public\?/
const CSS_URL_RE = /url\((\/[^)]+)\)/g
const CSS_URL_SINGLE_RE = /url\(\/[^)]+\)/
const CSS_REQUEST_RE = /\.(?:css|less|sass|scss|styl|stylus|pcss|postcss|sss)(?:$|\?)/

function stringDelimiter (token: Token) {
  switch (token.type) {
    case 'StringLiteral':
      return token.value[0]!
    case 'NoSubstitutionTemplate':
    case 'TemplateHead':
    case 'TemplateMiddle':
    case 'TemplateTail':
      return '`'
  }
}

interface VitePublicDirsPluginOptions {
  dev?: boolean
  baseURL?: string
}

export const PublicDirsPlugin = (options: VitePublicDirsPluginOptions): Plugin[] => {
  const { resolveFromPublicAssets } = useResolveFromPublicAssets()

  return [
    {
      name: 'nuxt:vite-public-dir-resolution-dev',
      apply () {
        return !!options.dev && !!options.baseURL && options.baseURL !== '/'
      },
      transform: {
        filter: { id: CSS_REQUEST_RE, code: CSS_URL_SINGLE_RE },
        handler (code, id, meta?: unknown) {
          const s = rolldownString(code, id, meta)
          for (const match of code.matchAll(CSS_URL_RE)) {
            const [full, url] = match
            if (url && resolveFromPublicAssets(url)) {
              s.update(match.index, match.index + full.length, `url(${joinURL(options.baseURL!, url)})`)
            }
          }

          return generateTransform(s, id)
        },
      },
    },
    {
      name: 'nuxt:vite-public-dir-resolution',
      load: {
        order: 'pre',
        filter: {
          id: PREFIX_RE,
        },
        handler (id) {
          return `import { publicAssetsURL } from '#internal/nuxt/paths';export default publicAssetsURL(${JSON.stringify(decodeURIComponent(id.slice(PREFIX.length)))})`
        },
      },
      resolveId: {
        order: 'post',
        filter: {
          id: {
            exclude: [/^\/__skip_vite$/, /^[^/]/, /^\/@fs/],
          },
        },
        handler (id) {
          if (resolveFromPublicAssets(id)) {
            return PREFIX + encodeURIComponent(id)
          }
        },
      },
      renderChunk: {
        // only chunks with a root-relative `url()` can reference a public asset
        filter: { code: CSS_URL_SINGLE_RE },
        handler (code, chunk, outputOptions, meta?: unknown) {
          if (!isInlineStyleId(chunk.facadeModuleId)) { return }

          const s = rolldownString(code, chunk.fileName, meta)
          let offset = 0
          for (const token of jsTokens(code)) {
            const start = offset
            offset += token.value.length
            const q = stringDelimiter(token)
            if (!q) { continue }
            for (const match of token.value.matchAll(CSS_URL_RE)) {
              const [full, url] = match
              if (url && resolveFromPublicAssets(url)) {
                const index = start + match.index
                s.update(index, index + full.length, `url(${q} + publicAssetsURL(${q}${url}${q}) + ${q})`)
              }
            }
          }

          if (!s.hasChanged()) {
            return
          }
          s.prepend(`import { publicAssetsURL } from '#internal/nuxt/paths';`)
          if (!outputOptions?.sourcemap) {
            return { code: s.toString(), map: null }
          }
          return generateTransform(s, chunk.fileName)
        },
      },
      generateBundle (_outputOptions, bundle) {
        for (const [file, chunk] of Object.entries(bundle)) {
          if (!file.endsWith('.css') || chunk.type !== 'asset') { continue }

          let css = chunk.source.toString()
          let wasReplaced = false
          for (const [full, url] of css.matchAll(CSS_URL_RE)) {
            if (url && resolveFromPublicAssets(url)) {
              const relativeURL = relative(withLeadingSlash(dirname(file)), url)
              css = css.replace(full, `url(${relativeURL})`)
              wasReplaced = true
            }
          }
          if (wasReplaced) {
            chunk.source = css
          }
        }
      },
    },
  ]
}

const PUBLIC_ASSETS_RE = /[?#].*$/
export function useResolveFromPublicAssets () {
  const nitro = tryUseNitro()
  const nuxt = nitro ? undefined : tryUseNuxt()
  const layerPublicAssets = nuxt ? getLayerDirectories(nuxt).map(dirs => ({ dir: dirs.public, baseURL: '/' })) : []

  function resolveFromPublicAssets (id: string) {
    for (const dir of nitro?.options.publicAssets || layerPublicAssets) {
      if (!id.startsWith(withTrailingSlash(dir.baseURL || '/'))) { continue }
      const path = id.replace(PUBLIC_ASSETS_RE, '').replace(withTrailingSlash(dir.baseURL || '/'), withTrailingSlash(dir.dir))
      if (existsSync(path)) {
        return id
      }
    }
  }

  return { resolveFromPublicAssets }
}
