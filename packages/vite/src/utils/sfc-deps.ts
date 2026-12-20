import { AsyncLocalStorage } from 'node:async_hooks'
import { existsSync, readFileSync, realpathSync } from 'node:fs'
import { isBuildCacheEnabled } from '@nuxt/kit/internal'
import type { Nuxt } from '@nuxt/schema'

const vueScriptDepTracker = new AsyncLocalStorage<Set<string>>()
const typeCacheInvalidators = new Set<(file: string) => void>()

export function withVueScriptDepTracker<T> (deps: Set<string>, fn: () => T): T {
  return vueScriptDepTracker.run(deps, fn)
}

export function invalidateVueTypeCache (file: string): void {
  for (const invalidate of typeCacheInvalidators) {
    invalidate(file)
  }
}

const defaultSfcFs = {
  fileExists: (file: string) => existsSync(file),
  readFile: (file: string) => existsSync(file) ? readFileSync(file, 'utf-8') : undefined,
  realpath: (file: string) => realpathSync(file),
}

/** Wrap an SFC compiler so the build cache can track the files that imported types are resolved from. */
export function trackSfcDeps<T> (nuxt: Nuxt, compiler: T): T {
  const original = compiler as any
  if (!isBuildCacheEnabled(nuxt) || !original?.compileScript) {
    return compiler
  }
  if (typeof original.invalidateTypeCache === 'function') {
    typeCacheInvalidators.add(original.invalidateTypeCache)
  }
  return {
    ...original,
    compileScript (descriptor: any, scriptOptions: any) {
      const collector = vueScriptDepTracker.getStore()
      if (!collector) {
        return original.compileScript(descriptor, scriptOptions)
      }
      const baseFs = scriptOptions?.fs ?? defaultSfcFs
      const trackedFs = {
        fileExists (file: string) {
          collector.add(file)
          return baseFs.fileExists(file)
        },
        readFile (file: string) {
          collector.add(file)
          return baseFs.readFile(file)
        },
        realpath: baseFs.realpath
          ? (file: string) => {
              collector.add(file)
              return baseFs.realpath(file)
            }
          : undefined,
      }
      const result = original.compileScript(descriptor, { ...scriptOptions, fs: trackedFs })
      if (Array.isArray(result?.deps)) {
        for (const dep of result.deps) {
          collector.add(dep)
        }
      }
      return result
    },
  } as T
}
