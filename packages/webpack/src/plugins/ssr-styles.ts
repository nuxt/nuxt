import { existsSync, readFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { pathToFileURL } from 'node:url'
import process from 'node:process'
import { isAbsolute, normalize, relative, resolve } from 'pathe'
import { withTrailingSlash } from 'ufo'
import { genArrayFromRaw, genObjectFromRawEntries } from 'knitwork'
import type { Nuxt } from '@nuxt/schema'
import { resolveAlias, setBuildOutput, useNitro } from '@nuxt/kit'
import { VUE_ID_RE, parseModuleId } from '../../../nuxt/src/core/utils/plugins.ts'
import type { Compilation, Compiler, Module, NormalModule } from 'webpack'
import type { CssModule } from 'mini-css-extract-plugin'
import { compileStyle, parse } from '@vue/compiler-sfc'

import type { BuilderImpl } from '../builder-registry.ts'
import { getBuilderImpl } from '../builder-registry.ts'

const CSS_URL_RE = /url\((['"]?)(\/[^)]+?)\1\)/g

const isCSSLike = (name: string) => /\.(?:css|scss|sass|less|styl(?:us)?|postcss|pcss)(?:\?|$)/.test(name)

function normalizePath (nuxt: Nuxt, id?: string | null): string | null {
  if (!id) { return null }
  const { pathname } = parseModuleId(id)
  const rel = relative(nuxt.options.srcDir, pathname)
  if (rel.startsWith('..')) { return null }
  return rel
}

function resolveFilePath (id?: string | null): string | null {
  if (!id) { return null }
  return parseModuleId(normalize(id)).pathname || null
}

function sanitizeStyleAssetName (rel: string) {
  return rel.replace(/[\\/]/g, '_').replace(/\.{2,}/g, '_')
}

function normalizeCSSContent (css: string) {
  return css
    .trim()
    .replace(/(--[^:]+):\s*'([^']*)'/g, '$1:"$2"')
    .replace(/:\s+/g, ':')
    .replace(/\s*\{\s*/g, '{')
    .replace(/;\s*\}/g, '}')
    .replace(/\s*\}\s*/g, '}')
}

// Fallback to extract styles directly from .vue files
// (for server-only components not in client build)
// Uses vue-compiler-sfc to properly process scoped styles

// Reproduces the active Vue loader's scope id so styles extracted here match
// the ids emitted by the server build. The loaders use different hash functions,
// selected through the injected builder implementation.
function getVueLoaderScopeId (filePath: string, source: string, rootContext: string, getVueLoaderHash: BuilderImpl['getVueLoaderHash']) {
  const rawShortFilePath = relative(rootContext || process.cwd(), filePath).replace(/^(?:\.\.[/\\])+/, '')
  const shortFilePath = normalize(rawShortFilePath).replace(/\\/g, '/')
  return getVueLoaderHash(`${shortFilePath}\n${source.replace(/\r\n/g, '\n')}`)
}

function extractVueStyles (filePath: string, rootContext: string, getVueLoaderHash: BuilderImpl['getVueLoaderHash']): string[] {
  try {
    const src = readFileSync(filePath, 'utf8')
    const { descriptor } = parse(src, { filename: filePath })
    const styles: string[] = []
    const scopeId = getVueLoaderScopeId(filePath, src, rootContext, getVueLoaderHash)

    for (let i = 0; i < descriptor.styles.length; i++) {
      const style = descriptor.styles[i]!
      const result = compileStyle({
        source: style.content,
        filename: filePath,
        id: `data-v-${scopeId}`,
        scoped: style.scoped,
      })

      if (!result.errors.length && result.code) {
        styles.push(normalizeCSSContent(result.code))
      }
    }

    return styles
  } catch {
    return []
  }
}

export interface SSRStylesPluginOptions {
  /**
   * Hash used by the Vue loader to generate scope IDs, when extracting the styles of server-only components.
   * Defaults to the hash of the active webpack or rspack builder implementation.
   */
  getVueLoaderHash?: BuilderImpl['getVueLoaderHash']
  /**
   * Name of the server compiler.
   * @default 'server'
   */
  serverName?: string
}

export class SSRStylesPlugin {
  private nuxt: Nuxt
  private getVueLoaderHash: BuilderImpl['getVueLoaderHash']
  private serverName: string
  private clientCSSByIssuer = new Map<string, Set<string>>()
  private clientVueModules = new Set<string>()
  private chunksWithInlinedCSS = new Set<string>()
  private globalCSSPaths = new Set<string>()

  constructor (nuxt: Nuxt, options: SSRStylesPluginOptions = {}) {
    this.nuxt = nuxt
    this.getVueLoaderHash = options.getVueLoaderHash ?? (value => getBuilderImpl().getVueLoaderHash(value))
    this.serverName = options.serverName ?? 'server'
    this.globalCSSPaths = this.resolveGlobalCSS()

    // Remove CSS entries from manifest for global CSS and files that will have inlined styles
    nuxt.hook('build:manifest', (manifest) => {
      for (const [id, chunk] of Object.entries(manifest)) {
        if (chunk.isEntry && chunk.src) {
          // Track entry modules
          this.chunksWithInlinedCSS.add(chunk.src)
        } else if (this.chunksWithInlinedCSS.has(id)) {
          // Remove CSS for chunks with inlined styles
          chunk.css &&= []
        }

        // Remove global CSS from all chunks
        if (chunk.css?.length) {
          chunk.css = chunk.css.filter((cssPath) => {
            // Check if this CSS file corresponds to a global CSS module
            for (const globalPath of this.globalCSSPaths) {
              if (cssPath.includes(globalPath.split('/').pop() || '')) {
                return false
              }
            }
            return true
          })
        }
      }
    })
  }

  private shouldInline (mod: Module) {
    const shouldInline = this.nuxt.options.features.inlineStyles
    if (typeof shouldInline === 'boolean') {
      return shouldInline
    }
    return shouldInline(mod.identifier())
  }

  private escapeTemplateLiteral (str: string) {
    return str.replace(/[`\\$]/g, m => m === '$' ? '\\$' : `\\${m}`)
  }

  private buildAssetPath (url: string) {
    const assetsBase = withTrailingSlash(this.nuxt.options.app.buildAssetsDir || '/_nuxt/')
    return url.startsWith(assetsBase) ? url.slice(assetsBase.length) : null
  }

  private isPublicAsset (url: string, nitro: ReturnType<typeof useNitro>) {
    const cleaned = url.replace(/[?#].*$/, '')
    for (const dir of nitro.options.publicAssets) {
      const base = withTrailingSlash(dir.baseURL || '/')
      if (!url.startsWith(base)) { continue }
      const path = cleaned.replace(base, withTrailingSlash(dir.dir))
      if (existsSync(path)) {
        return true
      }
    }
    return false
  }

  private rewriteStyle (css: string, nitro: ReturnType<typeof useNitro>) {
    let changed = false
    let needsPublicAsset = false
    let needsBuildAsset = false
    let lastIndex = 0
    let out = '`'

    for (const match of css.matchAll(CSS_URL_RE)) {
      const index = match.index ?? 0
      const before = css.slice(lastIndex, index)
      if (before) {
        out += this.escapeTemplateLiteral(before)
      }

      const full = match[0]
      const rawUrl = match[2] || ''
      const stripped = rawUrl.replace(/[?#].*$/, '')
      const quote = match[1] || ''
      // build assets live within the public directory, so they must be matched first
      const buildAssetPath = this.buildAssetPath(stripped)

      if (buildAssetPath) {
        needsBuildAsset = true
        changed = true
        out += `url(${quote}\${buildAssetsURL(${JSON.stringify(buildAssetPath + rawUrl.slice(stripped.length))})}${quote})`
      } else if (this.isPublicAsset(stripped, nitro)) {
        needsPublicAsset = true
        changed = true
        out += `url(${quote}\${publicAssetsURL(${JSON.stringify(rawUrl)})}${quote})`
      } else {
        out += this.escapeTemplateLiteral(full)
      }

      lastIndex = index + full.length
    }

    const tail = css.slice(lastIndex)
    if (tail) {
      out += this.escapeTemplateLiteral(tail)
    }
    out += '`'

    return {
      code: changed ? out : JSON.stringify(css),
      needsPublicAsset,
      needsBuildAsset,
    }
  }

  private resolveGlobalCSS (): Set<string> {
    const req = createRequire(this.nuxt.options.rootDir)
    const resolved = new Set<string>()
    const entries = (this.nuxt.options.css as GlobalCSSEntry[] | undefined) || []

    for (const entry of entries) {
      const src = typeof entry === 'string' ? entry : entry?.src
      if (!src) { continue }
      const path = this.resolveCSSRequest(src, req)
      if (path) {
        resolved.add(path)
      }
    }

    return resolved
  }

  private resolveCSSRequest (request: string, req: ReturnType<typeof createRequire>): string | null {
    const candidates = new Set<string>()

    const resolved = resolveAlias(request, this.nuxt.options.alias)
    if (isAbsolute(resolved)) {
      candidates.add(resolved)
    } else {
      candidates.add(resolve(this.nuxt.options.srcDir, resolved))
    }

    try {
      candidates.add(req.resolve(request))
    } catch {
      // ignore modules that can't be found
    }

    for (const candidate of candidates) {
      const path = resolveFilePath(candidate)
      if (path) {
        return path
      }
    }

    return null
  }

  apply (compiler: Compiler) {
    if (this.nuxt.options.dev) { return }
    const isClient = compiler.options.name === 'client'
    const isServer = compiler.options.name === this.serverName
    if (!isClient && !isServer) { return }

    compiler.hooks.thisCompilation.tap('SSRStylesPlugin', (compilation) => {
      // Server build may have server-only components (islands) not in client build
      this.collectCSS(compilation)

      if (isClient) {
        this.removeGlobalCSSFromClient(compilation)
      }

      if (isServer) {
        this.emitServerStyles(compilation)
      }
    })
  }

  private emitServerStyles (compilation: Compilation) {
    const { webpack } = compilation.compiler
    const stage = webpack.Compilation.PROCESS_ASSETS_STAGE_SUMMARIZE
    compilation.hooks.processAssets.tap({ name: 'SSRStylesPlugin', stage }, () => {
      const nitro = this.nuxt.runWithContext(useNitro)
      // Start with client CSS as baseline, then add server-specific CSS from bundle parsing
      // Client CSS includes styles from mini-css-extract-plugin that may not appear in server bundle
      const collected = new Map<string, Set<string>>(this.clientCSSByIssuer)

      // Collect entry module IDs first (including CSS files and Vue files)
      const entryModules = new Set<string>()
      for (const entrypoint of compilation.entrypoints.values()) {
        const primaryChunk = typeof entrypoint.getEntrypointChunk === 'function' ? entrypoint.getEntrypointChunk() : undefined
        const chunks = primaryChunk ? [primaryChunk] : entrypoint.chunks
        for (const chunk of chunks) {
          for (const mod of compilation.chunkGraph.getChunkModulesIterable(chunk)) {
            if ('resource' in mod && typeof mod.resource === 'string') {
              // For entry modules, use resolveFilePath to get the absolute path
              const resolved = resolveFilePath(mod.resource)
              if (resolved) {
                // Try normalized path first (relative to srcDir)
                const rel = normalizePath(this.nuxt, resolved)
                if (rel) {
                  entryModules.add(rel)
                } else {
                  // For files outside srcDir, use the absolute path
                  entryModules.add(resolved)
                }
              }
            }
          }
        }
      }

      // Fallback: extract styles from server-only Vue components
      for (const module of compilation.modules) {
        const normal = module as NormalModule
        const resource = normal.resource
        if (!resource || !VUE_ID_RE.test(resource)) { continue }
        const rel = normalizePath(this.nuxt, resource)
        if (!rel) { continue }
        if (collected.has(rel)) { continue }
        // server-only components have no client chunk to load their styles from, so they are always inlined
        if (this.clientVueModules.has(rel) && !this.shouldInline(module)) { continue }

        const vueStyles = extractVueStyles(resolveFilePath(resource) || resource, compilation.compiler.context, this.getVueLoaderHash)
        if (vueStyles.length) {
          collected.set(rel, new Set(vueStyles))
        }
      }

      const emitted: Record<string, string> = {}
      const rawSource = webpack.sources.RawSource

      for (const [rel, cssSet] of collected.entries()) {
        if (!cssSet.size) { continue }
        const stylesArray = Array.from(cssSet)
        const transformed = stylesArray.map(style => this.rewriteStyle(style, nitro))
        const needsPublicAssets = transformed.some(t => t.needsPublicAsset)
        const needsBuildAssets = transformed.some(t => t.needsBuildAsset)
        const imports: string[] = []
        if (needsPublicAssets || needsBuildAssets) {
          const names: string[] = []
          if (needsBuildAssets) { names.push('buildAssetsURL') }
          if (needsPublicAssets) { names.push('publicAssetsURL') }
          imports.push(`import { ${names.join(', ')} } from '#internal/nuxt/paths'`)
        }
        const moduleSource = [
          ...imports,
          `export default ${genArrayFromRaw(transformed.map(t => t.code))}`,
        ].filter(Boolean).join('\n')
        const styleModuleName = `${sanitizeStyleAssetName(rel)}-styles.mjs`
        compilation.emitAsset(styleModuleName, new rawSource(moduleSource))
        emitted[rel] = styleModuleName
        this.chunksWithInlinedCSS.add(rel)
      }

      const stylesSource = [
        'const interopDefault = r => r.default || r || []',
        `export default ${genObjectFromRawEntries(
          Object.entries(emitted).map(([key, value]) => [key, `() => import('./${value}').then(interopDefault)`]) as [string, string][],
        )}`,
      ].join('\n')

      compilation.emitAsset('styles.mjs', new rawSource(stylesSource))
      const stylesPath = resolve(compilation.options.output.path || resolve(this.nuxt.options.buildDir, 'dist/server'), 'styles.mjs')
      setBuildOutput('ssrStyles', () => [
        `export { default } from ${JSON.stringify(pathToFileURL(stylesPath).href)}`,
        'export const inlinedCSS = {}',
        'export const styleDeps = {}',
      ].join('\n'), this.nuxt)

      const entryIds = Array.from(this.chunksWithInlinedCSS).filter(id => entryModules.has(id))
      setBuildOutput('entryIds', () => `export default ${JSON.stringify(entryIds)}`, this.nuxt)
    })
  }

  private findIssuer (compilation: Compilation, mod: Module): (Module & { resource: string }) | null {
    let issuer: Module | null | undefined = compilation.moduleGraph.getIssuer(mod)
    while (issuer) {
      if ('resource' in issuer && typeof issuer.resource === 'string') {
        return issuer as Module & { resource: string }
      }
      issuer = compilation.moduleGraph.getIssuer(issuer)
    }
    return null
  }

  private findIssuerPath (compilation: Compilation, mod: Module): string | null {
    return this.findIssuer(compilation, mod)?.resource ?? null
  }

  private removeGlobalCSSFromClient (compilation: Compilation) {
    // this runs at stage 650, before the main CSS collection at stage 700.
    const stage = 650

    compilation.hooks.processAssets.tap({ name: 'SSRStylesPlugin:RemoveGlobalCSS', stage }, () => {
      for (const chunk of compilation.chunks) {
        if (chunk.name === 'nuxt-global-css') {
          // collect CSS from this chunk before deleting
          const cssAssets: string[] = []
          for (const file of Array.from(chunk.files)) {
            const filename = String(file)
            if (isCSSLike(filename)) {
              const asset = compilation.getAsset(filename)
              const source = asset?.source
              const content = source && typeof source.source === 'function' ? source.source() : null
              const text = typeof content === 'string' ? content : (content instanceof Buffer ? content.toString('utf8') : '')
              if (text) {
                cssAssets.push(text)
              }
            }
          }

          // store CSS for all modules in this chunk
          if (cssAssets.length > 0) {
            for (const mod of compilation.chunkGraph.getChunkModulesIterable(chunk)) {
              const issuerPath = this.findIssuerPath(compilation, mod) || ('resource' in mod && typeof mod.resource === 'string' ? mod.resource : null)
              const normalized = normalizePath(this.nuxt, issuerPath)
              if (!normalized) { continue }
              const set = this.clientCSSByIssuer.get(normalized) || new Set<string>()
              for (const css of cssAssets) {
                set.add(normalizeCSSContent(css))
              }
              this.clientCSSByIssuer.set(normalized, set)
            }
          }

          // delete the CSS files from the client build
          for (const file of Array.from(chunk.files)) {
            const filename = String(file)
            if (isCSSLike(filename)) {
              compilation.deleteAsset(filename)
              chunk.files.delete(file)
            }
          }
        }
      }
    })
  }

  private collectCSS (compilation: Compilation) {
    const { webpack } = compilation.compiler
    const isServer = compilation.compiler.options.name === this.serverName
    const stage = isServer
      ? webpack.Compilation.PROCESS_ASSETS_STAGE_ADDITIONS
      : webpack.Compilation.PROCESS_ASSETS_STAGE_OPTIMIZE_TRANSFER

    const chunkCSSMeta = new Map<any, { files: string[], modules: NormalModule[] }>()

    compilation.hooks.processAssets.tap({ name: 'SSRStylesPlugin', stage }, () => {
      if (!isServer) {
        for (const mod of compilation.modules) {
          const resource = (mod as NormalModule).resource
          const rel = resource && VUE_ID_RE.test(resource) ? normalizePath(this.nuxt, resource) : null
          if (rel) {
            this.clientVueModules.add(rel)
          }
        }
      }

      // First, associate emitted CSS assets with the modules in their chunks
      const cssAssetsByChunk = new Map<any, string[]>()
      for (const chunk of compilation.chunks) {
        const cssAssets: string[] = []
        const chunkCSSFiles: string[] = []
        for (const file of chunk.files) {
          if (!isCSSLike(file)) { continue }
          chunkCSSFiles.push(file)
          const asset = compilation.getAsset(file)
          const source = asset?.source
          const content = source && typeof source.source === 'function' ? source.source() : null
          const text = typeof content === 'string' ? content : (content instanceof Buffer ? content.toString('utf8') : '')
          if (text) {
            cssAssets.push(text)
          }
        }
        if (chunkCSSFiles.length) {
          const chunkCSSModules = Array.from(compilation.chunkGraph.getChunkModulesIterable(chunk)) as NormalModule[]
          chunkCSSMeta.set(chunk, { files: chunkCSSFiles, modules: chunkCSSModules })
        }
        if (cssAssets.length) {
          cssAssetsByChunk.set(chunk, cssAssets)
        }
      }

      for (const [chunk, cssAssets] of cssAssetsByChunk) {
        const chunkModules = Array.from(compilation.chunkGraph.getChunkModulesIterable(chunk))
        const chunkPaths = new Set(chunkModules.map(mod => normalizePath(this.nuxt, mod.nameForCondition())))
        for (const mod of chunkModules) {
          if (!this.shouldInline(mod)) {
            continue
          }
          const issuer = this.findIssuer(compilation, mod)
          if (issuer && !this.shouldInline(issuer)) {
            continue
          }
          const issuerPath = issuer?.resource || ('resource' in mod && typeof mod.resource === 'string' ? mod.resource : null)
          const normalized = normalizePath(this.nuxt, issuerPath)
          // the issuer of a module imported from several chunks may be a component in another chunk
          if (!normalized || !chunkPaths.has(normalized)) { continue }
          const set = this.clientCSSByIssuer.get(normalized) || new Set<string>()
          for (const css of cssAssets) {
            set.add(normalizeCSSContent(css))
          }
          this.clientCSSByIssuer.set(normalized, set)
        }
      }

      for (const mod of compilation.modules) {
        if (!this.shouldInline(mod)) {
          continue
        }
        const issuerPath = this.findIssuerPath(compilation, mod)
        const normalized = normalizePath(this.nuxt, issuerPath)
        if (!normalized) {
          continue
        }

        const cssChunks = this.getModuleCSS(mod, compilation)

        if (!cssChunks.length) { continue }
        const set = this.clientCSSByIssuer.get(normalized) || new Set<string>()
        set.add(cssChunks.join('\n'))
        this.clientCSSByIssuer.set(normalized, set)
      }
    })
  }

  private getModuleCSS (mod: Module, _compilation: Compilation): string[] {
    const cssModule = mod as CssModule
    const cssChunks: string[] = []

    // Extract from mini-css-extract-plugin modules which have processed CSS
    if (mod.type === 'css/mini-extract' && Array.isArray(cssModule.content)) {
      for (const part of cssModule.content as Array<[string, string]>) {
        const css = part?.[1]
        if (css && typeof css === 'string') {
          cssChunks.push(normalizeCSSContent(css))
        }
      }
    }

    return cssChunks
  }
}

type GlobalCSSEntry = string | { src?: string }
