import { readdirSync, realpathSync, statSync } from 'node:fs'
import { join, normalize, relative, resolve } from 'pathe'
import { resolveModulePath } from 'exsolve'
import { isIgnored } from '@nuxt/kit'
import { isWithinDir } from '@nuxt/kit/internal'
import type { Nuxt } from '@nuxt/schema'
import type { NitroConfig } from 'nitro/types'

import { nitroBuildDiagnostics } from './diagnostics.ts'
import { SCANNED_FILE_RE, SCAN_IGNORE_RE, isNitroIgnored } from './scan-suffixes.ts'

const MODULE_GLOB_EXTENSIONS = '{js,mjs,cjs,ts,mts,cts,tsx,jsx}'
/** Keeps Nitro from loading the files in the `modules/` directory of each scan dir as Nitro modules. */
const SERVER_MODULES_IGNORE = [`modules/*.${MODULE_GLOB_EXTENSIONS}`, `modules/*/index.${MODULE_GLOB_EXTENSIONS}`]

const MODULE_ENTRY_RE = /^[^/]+(?:\/index\.[^/]+)?$/
const MODULE_EXTENSIONS = ['.mjs', '.cjs', '.js', '.mts', '.cts', '.ts']

interface ServerModulesOptions {
  scanDirs: string[]
  ignore: string[]
  listed: Set<string>
}

function isServerModule (nuxt: Nuxt, options: ServerModulesOptions, path: string): boolean {
  if (options.listed.has(path) || options.listed.has(realPath(path))) {
    return false
  }
  for (const scanDir of options.scanDirs) {
    const root = join(scanDir, 'modules')
    if (path === root || !isWithinDir(path, root)) {
      continue
    }
    const file = relative(root, path)
    return MODULE_ENTRY_RE.test(file) && SCANNED_FILE_RE.test(file) && !SCAN_IGNORE_RE.test(file) && !isIgnored(path, undefined, nuxt) && !isNitroIgnored(options, scanDir, path)
  }
  return false
}

function readDir (dir: string): string[] {
  try {
    return readdirSync(dir)
  } catch {
    return []
  }
}

function realPath (path: string): string {
  try {
    return normalize(realpathSync(path))
  } catch {
    return path
  }
}

function isFile (path: string): boolean {
  try {
    return statSync(path).isFile()
  } catch {
    return false
  }
}

/** The files Nitro would load as Nitro modules from the `modules/` directory of the scan dirs. */
export function findServerModules (nuxt: Nuxt, options: ServerModulesOptions): string[] {
  const found = new Set<string>()
  for (const scanDir of options.scanDirs) {
    const root = join(scanDir, 'modules')
    for (const entry of readDir(root)) {
      const path = join(root, entry)
      for (const candidate of [path, ...readDir(path).map(child => join(path, child))]) {
        if (isServerModule(nuxt, options, candidate) && isFile(candidate)) {
          found.add(candidate)
        }
      }
    }
  }
  return [...found].sort()
}

function report (nuxt: Nuxt, paths: string[]) {
  nitroBuildDiagnostics.NUXT_B9018({
    count: paths.length,
    files: paths.map(path => `\`${isWithinDir(path, nuxt.options.rootDir) ? relative(nuxt.options.rootDir, path) : path}\``).join('\n  - '),
  })
}

/**
 * Stop Nitro from loading the files in `server/modules/` as Nitro modules, and report the
 * files it would have loaded. Modules listed in `nitro.modules` are still installed.
 */
export function setupServerModules (nuxt: Nuxt, nitroConfig: NitroConfig): void {
  const rootDir = nitroConfig.rootDir || nuxt.options.rootDir
  const options: ServerModulesOptions = {
    scanDirs: [...new Set([nitroConfig.serverDir, ...nitroConfig.scanDirs || []].filter((dir): dir is string => typeof dir === 'string').map(dir => resolve(rootDir, dir)))],
    ignore: [...nitroConfig.ignore || []],
    listed: new Set(),
  }
  for (const mod of nitroConfig.modules || []) {
    const path = typeof mod === 'string' && resolveModulePath(mod, { from: rootDir, extensions: MODULE_EXTENSIONS, try: true })
    if (path) {
      options.listed.add(path)
    }
  }

  nitroConfig.ignore = [...options.ignore, ...SERVER_MODULES_IGNORE]

  const found = findServerModules(nuxt, options)
  if (found.length > 0) {
    report(nuxt, found)
  }

  if (!nuxt.options.dev) {
    return
  }
  const reported = new Set(found)
  nuxt.hook('builder:watch', (event, relativePath) => {
    if (event !== 'add') {
      return
    }
    const path = resolve(nuxt.options.srcDir, relativePath)
    if (reported.has(path) || !isServerModule(nuxt, options, path)) {
      return
    }
    reported.add(path)
    report(nuxt, [path])
  })
}
