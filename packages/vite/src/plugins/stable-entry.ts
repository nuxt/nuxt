import { setBuildOutput } from '@nuxt/kit'
import { addClientBuildState, waitForClientBuild } from '@nuxt/kit/internal'
import type { Nuxt } from '@nuxt/schema'
import escapeStringRegexp from 'escape-string-regexp'
import { generateTransform, rolldownString } from 'rolldown-string'
import { basename } from 'pathe'
import { withoutLeadingSlash } from 'ufo'
import type { Plugin } from 'vite'
import { toArray } from '../utils/index.ts'

export function StableEntryPlugin (nuxt: Nuxt): Plugin {
  let entryFileName: string | undefined
  let entryChunkFileName: string | undefined
  const entryStaticImports = new Set<string>()
  let appliesToClient = false

  // synchronous when the client build cannot produce an entry file name, so the value can be
  // inlined before the server build has bundled
  setBuildOutput('entryChunkName', () => {
    const body = () => `export const entryFileName = ${JSON.stringify(entryFileName)}`
    return appliesToClient ? waitForClientBuild(nuxt).then(body) : body()
  }, nuxt)
  addClientBuildState<string | undefined>('stable-entry', {
    save: () => entryFileName,
    restore: (name) => { entryFileName = name },
  }, nuxt)

  return {
    name: 'nuxt:stable-entry',
    apply: () => !nuxt.options.dev && nuxt.options.experimental.entryImportMap,
    configEnvironment (name, config) {
      if (name !== 'client' || config.build?.modulePreload === false) {
        return
      }
      const modulePreload = typeof config.build?.modulePreload === 'object' ? config.build.modulePreload : {}
      const resolveDependencies = modulePreload.resolveDependencies
      return {
        build: {
          modulePreload: {
            ...modulePreload,
            // the entry and everything it statically imports are already loaded by the time
            // any chunk could preload them, and a chunk that reaches them only through
            // `#entry` does not have their filenames in its hash. Leaving them in the list
            // would let the same [hash] filename be emitted with different content across
            // builds. An html host is the build document preloading the entry's own imports,
            // which it loads immediately, so those are kept
            resolveDependencies: (filename, deps, context) => {
              const resolved = resolveDependencies ? resolveDependencies(filename, deps, context) : deps
              return context.hostType === 'js' ? resolved.filter(dep => !entryStaticImports.has(dep)) : resolved
            },
          },
        },
      }
    },
    applyToEnvironment (environment) {
      if (environment.name !== 'client') {
        return false
      }
      if (environment.config.build.target) {
        const targets = toArray(environment.config.build.target)
        if (!targets.every(isSupported)) {
          return false
        }
      }
      // only apply plugin if the entry file name is hashed
      const hashed = toArray(environment.config.build.rolldownOptions?.output)
        .some(output => typeof output?.entryFileNames === 'string' && output?.entryFileNames.includes('[hash]'))
      appliesToClient ||= hashed
      return hashed
    },
    renderChunk (code, chunk, outputOptions, meta) {
      const entry = Object.values(meta.chunks).find(chunk => chunk.isEntry && chunk.name === 'entry')?.fileName
      if (!entry || !chunk.imports.includes(entry)) {
        return
      }

      const filename = new RegExp(`(?<=['"])[\\./]*${escapeStringRegexp(basename(entry))}`, 'g')
      if (!outputOptions?.sourcemap) {
        const next = code.replaceAll(filename, '#entry')
        return next === code ? undefined : { code: next, map: null }
      }
      const s = rolldownString(code, chunk.fileName, meta)
      s.replaceAll(filename, '#entry')

      return s.hasChanged() ? generateTransform(s, chunk.fileName) : undefined
    },
    generateBundle: {
      order: 'pre',
      handler (_options, bundle) {
        entryChunkFileName = Object.values(bundle).find(chunk => chunk.type === 'chunk' && chunk.isEntry && chunk.name === 'entry')?.fileName
        entryStaticImports.clear()
        const stack = entryChunkFileName ? [entryChunkFileName] : []
        while (stack.length) {
          const fileName = stack.pop()!
          if (entryStaticImports.has(fileName)) { continue }
          entryStaticImports.add(fileName)
          const chunk = bundle[fileName]
          if (chunk?.type === 'chunk') {
            stack.push(...chunk.imports)
          }
        }
      },
    },
    writeBundle () {
      let entry = entryChunkFileName
      const prefix = withoutLeadingSlash(nuxt.options.app.buildAssetsDir)
      if (entry?.startsWith(prefix)) {
        entry = entry.slice(prefix.length)
      }
      entryFileName = entry
    },
  }
}

// https://developer.mozilla.org/en-US/docs/Web/HTML/Reference/Elements/script/type/importmap#browser_compatibility
const supportedEnvironments = {
  chrome: 89,
  edge: 89,
  firefox: 108,
  ie: Infinity,
  ios: 16.4,
  opera: 75,
  safari: 16.4,
}

function isSupported (target: string) {
  const [engine, _version] = target.split(/(?<=[a-z])(?=\d)/)
  const constraint = supportedEnvironments[engine as keyof typeof supportedEnvironments]
  if (!constraint) {
    return true
  }
  const version = Number(_version)
  return Number.isNaN(version) || Number(version) >= constraint
}
