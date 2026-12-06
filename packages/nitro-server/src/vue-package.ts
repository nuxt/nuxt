import { readFileSync } from 'node:fs'
import { matchesGlob, resolve as nativeResolve } from 'node:path'
import { basename, dirname, join, relative } from 'pathe'
import { bundlerDiagnostics, parseNodeModulePath, resolveVuePackageImporter, resolveVuePackages } from '@nuxt/kit/internal'
import type { Nuxt } from '@nuxt/schema'
import type { Nitro } from 'nitropack/types'
import type { ModuleInfo, Plugin } from 'rollup'

import { toArray } from './utils.ts'

// resolved from their dependent so that a hoisted copy of another version is not bundled
const VUE_SPECIFIERS: Array<[specifier: string, dependent?: string]> = [
  ['vue'],
  ['vue/server-renderer'],
  ['vue/jsx-runtime'],
  ['vue/jsx-dev-runtime'],
  ['@vue/shared', 'vue'],
  ['@vue/runtime-dom', 'vue'],
  ['@vue/runtime-core', '@vue/runtime-dom'],
  ['@vue/reactivity', '@vue/runtime-core'],
  ['@vue/server-renderer', 'vue'],
]

const VUE_PACKAGE_RE = String.raw`(?:vue|@vue[\\/](?:shared|reactivity|runtime-core|runtime-dom|server-renderer))`
const VUE_PACKAGE_ID_RE = new RegExp(String.raw`^${VUE_PACKAGE_RE}$`)
const VUE_SPECIFIER_RE = new RegExp(String.raw`^${VUE_PACKAGE_RE}(?:/|$)`)
const VUE_MODULE_RE = new RegExp(String.raw`(?:^|[\\/])node_modules[\\/]${VUE_PACKAGE_RE}[\\/]`)
const IMPORT_META_STUB_RE = /^(?:import\s+(\w+)\s+from\s*["']node:process["'];?\s*globalThis\._importMeta_\s*=\s*\{\s*url:[^,]+,\s*env:\s*\1\.env\s*\}|globalThis\._importMeta_\s*=\s*\{\s*url:[^,]+,\s*env:\s*\{\s*\}\s*\})(?:;\s*|\s*$)/
const IMPORT_META_RESET_RE = /globalThis\._importMeta_\s*=(?!\s*globalThis\._importMeta_)/
const SHEBANG_RE = /^#![^\n]*\n/
const IDENTIFIER_RE = /^[$_a-z][$\w]*$/i
const PROVIDED_SUBPATH_RE = /^\.\/(?:package\.json|index\.m?js|dist\/[\w.-]+\.cjs(?:\.prod)?\.js|(?:server-renderer|jsx-runtime|jsx-dev-runtime)\/index\.m?js)$/
const VUE_CHUNK_DIR = 'chunks/_/vue'
const VUE_CJS_REGISTER_FILE = 'chunks/_/vue-cjs.mjs'
const VUE_REGISTRY_SYMBOL = `Symbol.for('nuxt.vue')`
const VUE_HOOKS_SYMBOL = `Symbol.for('nuxt.vue.hooks')`
const VUE_LOADER_SYMBOL = `Symbol.for('nuxt.vue.loader')`

/**
 * Bundles the Vue runtime into a production server build that would otherwise trace Vue into
 * `node_modules`. The bundled entry chunks are emitted under `chunks/_/vue/` so `.output/server`
 * stays runnable even when `node_modules` is discarded and reinstalled from `package.json`, while
 * thin `node_modules` shims, deferred entry bootstrapping, and runtime module hooks ensure the app
 * and any traced ESM or CommonJS dependency share a single copy of its ES module bundler build.
 */
export function setupVuePackage (nuxt: Nuxt, nitro: Nitro): void {
  if (
    nuxt.options.dev ||
    nuxt.options.vue.runtimeCompiler ||
    !nuxt.options.experimental.externalVue ||
    nitro.options.node === false ||
    nitro.options.noExternals ||
    nitro.options.inlineDynamicImports ||
    nitro.options.externals.trace === false
  ) {
    return
  }

  nitro.options.externals.inline = [
    ...nitro.options.externals.inline || [],
    (id: string) => VUE_SPECIFIER_RE.test(id) || VUE_MODULE_RE.test(id),
  ]

  const ignoredImports = new Set<string>()
  const traceOptions = nitro.options.externals.traceOptions ||= {}
  const ignore = traceOptions.ignore
  traceOptions.ignore = (path: string) => {
    if (VUE_MODULE_RE.test(path)) {
      ignoredImports.add(path)
      return true
    }
    if (typeof ignore === 'function') { return ignore(path) }
    return !!ignore && toArray(ignore).some(pattern => matchesGlob(path, pattern))
  }

  nitro.options.rollupConfig!.plugins = [...toArray(nitro.options.rollupConfig!.plugins || []), VuePackagePlugin(nuxt, ignoredImports)]
}

// rollup cannot render a module that was loaded with `this.load()` but never imported
function isInModuleGraph (info: ModuleInfo | null): boolean {
  return !!info && (info.isEntry || info.importers.length > 0 || info.dynamicImporters.length > 0 || info.implicitlyLoadedAfterOneOf.length > 0)
}

function toRelativeImport (fromFile: string, toFile: string): string {
  const rel = relative(dirname(fromFile), toFile)
  return rel.startsWith('.') ? rel : `./${rel}`
}

function createEsmShim (fromFile: string, chunkFile: string, hasDefault: boolean): string {
  const specifier = JSON.stringify(toRelativeImport(fromFile, chunkFile))
  return hasDefault
    ? `export * from ${specifier};\nexport { default } from ${specifier};\n`
    : `export * from ${specifier};\n`
}

function createCjsShim (fromFile: string, chunkFile: string): string {
  const rel = toRelativeImport(fromFile, chunkFile)
  return `const _u=require('node:url').pathToFileURL(require('node:path').resolve(__dirname,${JSON.stringify(rel)})).href;module.exports=globalThis[${VUE_REGISTRY_SYMBOL}]?.[process.platform==='win32'?_u.toLowerCase():_u]??require(${JSON.stringify(rel)});\n`
}

function createEntryBootstrap (entryFile: string, implFile: string, exports: string[], shebang: string): string {
  const registerImport = `import ${JSON.stringify(toRelativeImport(entryFile, VUE_CJS_REGISTER_FILE))};`
  const implImport = JSON.stringify(toRelativeImport(entryFile, implFile))
  if (exports.length === 0) {
    return `${shebang}${registerImport}await import(${implImport});\n`
  }
  const reexports = exports.map((name, i) => {
    if (name === 'default') {
      return `export default _m.default;`
    }
    const exported = IDENTIFIER_RE.test(name) ? name : JSON.stringify(name)
    return `const _e${i}=_m[${JSON.stringify(name)}];export{_e${i} as ${exported}};`
  }).join('')
  return `${shebang}${registerImport}const _m=await import(${implImport});${reexports}\n`
}

function createLoaderSource (withResolve: boolean): string {
  const init = `const S=${VUE_LOADER_SYMBOL};export function initialize(d){const g=globalThis[S]||={ci:d.ci,roots:[]};const i=g.roots.findIndex(x=>x.root===d.root);if(i>=0)g.roots[i]=d;else g.roots.push(d);g.roots.sort((a,b)=>b.root.length-a.root.length);}`
  if (!withResolve) {
    return init
  }
  return `${init}const isVue=s=>typeof s==='string'&&(s==='vue'||s.startsWith('vue/')||s.startsWith('@vue/'));export function resolve(s,c,n){const g=globalThis[S];if(g&&c.parentURL&&isVue(s)){const p=g.ci?c.parentURL.toLowerCase():c.parentURL;for(const e of g.roots)if(p.startsWith(e.root))return Object.hasOwn(e.specs,s)?{url:e.specs[s],shortCircuit:true}:n(s,c);}return n(s,c);}`
}

function createCjsRegister (
  entries: Array<{ specifier: string, chunkFileName: string }>,
  packageJsonEntries: Array<{ specifier: string, chunkFileName: string }>,
): string {
  const imports = entries.map(({ chunkFileName }, i) => `import * as m${i} from${JSON.stringify(toRelativeImport(VUE_CJS_REGISTER_FILE, chunkFileName))};`).join('')
  const rows = entries.map(({ specifier, chunkFileName }, i) => `[${JSON.stringify(specifier)},${JSON.stringify(toRelativeImport(VUE_CJS_REGISTER_FILE, chunkFileName))},m${i}]`).join(',')
  const pkgRows = packageJsonEntries.map(({ specifier, chunkFileName }) => `[${JSON.stringify(specifier)},${JSON.stringify(toRelativeImport(VUE_CJS_REGISTER_FILE, chunkFileName))}]`).join(',')
  const loaderWithResolve = JSON.stringify(`data:text/javascript,${encodeURIComponent(createLoaderSource(true))}`)
  const loaderInitOnly = JSON.stringify(`data:text/javascript,${encodeURIComponent(createLoaderSource(false))}`)
  return [
    `import M from'node:module';import{fileURLToPath as P,pathToFileURL as F}from'node:url';`,
    imports,
    `const ci=globalThis.process?.platform==='win32',norm=u=>ci?u.toLowerCase():u,`,
    `r=globalThis[${VUE_REGISTRY_SYMBOL}]||=Object.create(null),`,
    `w=m=>{const e=Object.defineProperty({},'__esModule',{value:true});for(const k of Object.keys(m))Object.defineProperty(e,k,{enumerable:true,get:()=>m[k]});return e},`,
    `specs=Object.create(null);`,
    `for(const[s,p,m]of[${rows}]){const u=new URL(p,import.meta.url).href;r[norm(u)]=w(m);specs[s]=u}`,
    `for(const[s,p]of[${pkgRows}])specs[s]=new URL(p,import.meta.url).href;`,
    `const root=norm(new URL('../../',import.meta.url).href),`,
    `isVue=s=>typeof s==='string'&&(s==='vue'||s.startsWith('vue/')||s.startsWith('@vue/')),`,
    `h=globalThis[${VUE_HOOKS_SYMBOL}]||=(()=>{`,
    `const roots=[],lookup=(p,s)=>{if(!p||!isVue(s))return;const n=norm(p);for(const e of roots)if(n.startsWith(e.root))return Object.hasOwn(e.specs,s)?e.specs[s]:void 0};`,
    `const origLoad=M._load;if(typeof origLoad==='function')M._load=function(q,p,i){const u=typeof p?.filename==='string'&&p.filename&&isVue(q)?lookup(F(p.filename).href,q):void 0;if(u){const k=norm(u);if(r[k])return r[k]}return origLoad.apply(this,arguments)};`,
    `const origResolve=M._resolveFilename;if(typeof origResolve==='function')M._resolveFilename=function(q,p,i,o){const u=typeof p?.filename==='string'&&p.filename&&isVue(q)?lookup(F(p.filename).href,q):void 0;if(u)return P(u);return origResolve.apply(this,arguments)};`,
    `let useRegister=false;`,
    `if(typeof M.registerHooks==='function')M.registerHooks({resolve(s,c,n){const u=lookup(c.parentURL,s);return u?{url:u,shortCircuit:true}:n(s,c)}});`,
    `else if(typeof M.register==='function')useRegister=true;`,
    `return{roots,useRegister,registered:false}`,
    `})();`,
    `const idx=h.roots.findIndex(e=>e.root===root);if(idx>=0)h.roots[idx]={root,specs};else h.roots.push({root,specs});h.roots.sort((a,b)=>b.root.length-a.root.length);`,
    `if(h.useRegister){const first=!h.registered;h.registered=true;M.register(first?${loaderWithResolve}:${loaderInitOnly},{parentURL:import.meta.url,data:{ci,root,specs}});}\n`,
  ].join('')
}

function VuePackagePlugin (nuxt: Nuxt, ignoredImports: Set<string>): Plugin {
  const packageFiles = new Set<string>()
  const emittedEntries: Array<{ specifier: string, chunkFileName: string, nodeModulesEsmFile: string }> = []
  return {
    name: 'nuxt:vue-package',
    resolveId: {
      order: 'pre',
      filter: { id: VUE_PACKAGE_ID_RE },
      async handler (id, importer, options) {
        const pkg = await this.resolve(`${id}/package.json`, importer, { ...options, skipSelf: true })
        if (!pkg || pkg.external) { return }
        const build = id === 'vue' ? 'vue.runtime' : id.slice('@vue/'.length)
        return nativeResolve(dirname(pkg.id), 'dist', `${build}.esm-bundler.js`)
      },
    },
    outputOptions (output) {
      const manualChunks = output.manualChunks
      if (manualChunks && typeof manualChunks !== 'function') {
        this.error('`manualChunks` must be a function to bundle Vue into the server build.')
      }
      return {
        ...output,
        manualChunks: (id, meta) => VUE_MODULE_RE.test(id) && isInModuleGraph(meta.getModuleInfo(id)) ? 'vue' : manualChunks?.(id, meta),
      }
    },
    async buildStart () {
      packageFiles.clear()
      emittedEntries.length = 0
      const importer = resolveVuePackageImporter(resolveVuePackages(nuxt), 'vue') ?? join(nuxt.options.appDir, 'entry.js')
      const vue = await this.resolve('vue', importer, { skipSelf: false })
      if (!vue || vue.external) {
        this.error('Could not resolve `vue` to bundle it into the server build.')
      }
      const exports = new Map<string, Record<string, { import: string, require: string, default: string }>>()
      const versions = new Map<string, string>()
      const resolvedIds = new Map([['vue', vue.id]])
      for (const [specifier, dependent] of VUE_SPECIFIERS) {
        const from = dependent ? resolvedIds.get(dependent) : importer
        if (!from) { continue }
        const resolved = await this.resolve(specifier, from, { skipSelf: false })
        if (!resolved || resolved.external) { continue }
        resolvedIds.set(specifier, resolved.id)
        const pkg = specifier.startsWith('@vue/') ? specifier : 'vue'
        const subpath = specifier.slice(pkg.length)
        const base = subpath ? `.${subpath}` : './index'
        const esmFile = `${base}.mjs`
        const cjsFile = `${base}.cjs`
        const chunkFileName = join(VUE_CHUNK_DIR, pkg, esmFile)
        const nodeModulesEsmFile = join('node_modules', pkg, esmFile)
        const nodeModulesCjsFile = join('node_modules', pkg, cjsFile)
        packageFiles.add(chunkFileName)
        emittedEntries.push({ specifier, chunkFileName, nodeModulesEsmFile })
        this.emitFile({ type: 'chunk', id: resolved.id, fileName: chunkFileName, preserveSignature: 'strict' })
        this.emitFile({ type: 'asset', fileName: nodeModulesCjsFile, source: createCjsShim(nodeModulesCjsFile, chunkFileName) })
        exports.set(pkg, { ...exports.get(pkg), [`.${subpath}`]: { import: esmFile, require: cjsFile, default: esmFile } })
        if (!versions.has(pkg)) {
          const { dir, name } = parseNodeModulePath(resolved.id)
          versions.set(pkg, JSON.parse(readFileSync(join(dir!, name!, 'package.json'), 'utf8')).version)
        }
      }
      const packageJsonEntries: Array<{ specifier: string, chunkFileName: string }> = []
      for (const [pkg, pkgExports] of exports) {
        const pkgJsonSource = JSON.stringify({
          name: pkg,
          version: versions.get(pkg),
          type: 'module',
          main: './index.cjs',
          exports: { ...pkgExports, './package.json': './package.json' },
        })
        this.emitFile({
          type: 'asset',
          fileName: join('node_modules', pkg, 'package.json'),
          source: pkgJsonSource,
        })
        const chunkPkgJsonFile = join(VUE_CHUNK_DIR, pkg, 'package.json')
        packageJsonEntries.push({ specifier: `${pkg}/package.json`, chunkFileName: chunkPkgJsonFile })
        this.emitFile({
          type: 'asset',
          fileName: chunkPkgJsonFile,
          source: JSON.stringify({
            name: pkg,
            version: versions.get(pkg),
            type: 'module',
          }),
        })
      }
      this.emitFile({
        type: 'asset',
        fileName: VUE_CJS_REGISTER_FILE,
        source: createCjsRegister(emittedEntries, packageJsonEntries),
      })
    },
    renderChunk: {
      order: 'post',
      handler (code, chunk) {
        if (packageFiles.has(chunk.fileName)) {
          const match = IMPORT_META_STUB_RE.exec(code)
          if (match && !chunk.imports.includes('node:process')) {
            const rest = code.slice(match[0].length)
            if (!rest.includes('_importMeta_')) {
              return { code: rest, map: null }
            }
          }
          // nitro points `globalThis._importMeta_` at each entry chunk, and these load after the server entry
          return { code: code.replace(IMPORT_META_RESET_RE, '$&globalThis._importMeta_||'), map: null }
        }
      },
    },
    generateBundle (options, bundle) {
      for (const { chunkFileName, nodeModulesEsmFile } of emittedEntries) {
        const chunk = bundle[chunkFileName]
        const hasDefault = chunk?.type === 'chunk' && chunk.exports.includes('default')
        this.emitFile({
          type: 'asset',
          fileName: nodeModulesEsmFile,
          source: createEsmShim(nodeModulesEsmFile, chunkFileName, hasDefault),
        })
      }
      if (options.format !== 'es' || packageFiles.size === 0) {
        return
      }
      for (const file of Object.values(bundle)) {
        if (file.type !== 'chunk' || !file.isEntry || packageFiles.has(file.fileName)) {
          continue
        }
        if (file.imports.length === 0 && file.dynamicImports.length === 0) {
          continue
        }
        const dir = dirname(file.fileName)
        const base = basename(file.fileName)
        let implFileName = dir === '.' ? `_${base}` : join(dir, `_${base}`)
        let suffix = 0
        while (implFileName in bundle) {
          implFileName = dir === '.' ? `_${++suffix}_${base}` : join(dir, `_${++suffix}_${base}`)
        }
        const shebang = SHEBANG_RE.exec(file.code)?.[0] ?? ''
        const implCode = shebang ? file.code.slice(shebang.length) : file.code
        this.emitFile({
          type: 'asset',
          fileName: implFileName,
          source: implCode,
        })
        file.code = createEntryBootstrap(file.fileName, implFileName, file.exports, shebang)
      }
    },
    writeBundle () {
      const unsupported = new Set<string>()
      for (const path of ignoredImports) {
        const { name, subpath } = parseNodeModulePath('/' + path)
        if (!subpath || !PROVIDED_SUBPATH_RE.test(subpath)) {
          unsupported.add(`\`${name}/${subpath?.slice(2)}\``)
        }
      }
      if (unsupported.size) {
        bundlerDiagnostics.NUXT_B7028({ imports: [...unsupported].join(', ') })
      }
    },
  }
}
