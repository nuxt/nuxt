import process from 'node:process'
import { existsSync, readdirSync } from 'node:fs'
import { resolve } from 'pathe'
import type { NuxtOptions } from '@nuxt/schema'

import { findWorkspaceDir } from '../workspace-dir.ts'
import { assign, objectOrEmpty, string } from '../validate.ts'
import type { RawConfig } from '../validate.ts'

export type LayerDirOptions = Pick<NuxtOptions, 'rootDir' | 'srcDir' | 'serverDir' | 'dir'>
export type PathOptions = LayerDirOptions & Pick<NuxtOptions, 'workspaceDir' | 'buildDir' | 'typesDir' | 'modulesDir' | 'analyzeDir'>

/** The resolved `dir.shared`, which is also resolved when `dir` is not an object. */
export interface SharedDirOptions {
  sharedDir: string
}

const SRC_DIR_MARKERS = ['assets', 'layouts', 'middleware', 'pages', 'plugins'] as const

export function resolveLayerDirs (input: RawConfig): LayerDirOptions & SharedDirOptions {
  const rootDir = typeof input.rootDir === 'string' ? resolve(input.rootDir) : process.cwd()
  const dirInput = objectOrEmpty(input.dir)

  const srcDirInput = string('srcDir', input.srcDir, undefined)
  const srcDir = srcDirInput ? resolve(rootDir, srcDirInput) : detectSrcDir(rootDir)
  const appDir = string('dir.app', dirInput.app, srcDir === rootDir ? 'app' : '.')
  const sharedDir = string('dir.shared', dirInput.shared, 'shared')

  return {
    rootDir,
    srcDir,
    serverDir: resolve(rootDir, string('serverDir', input.serverDir, 'server')),
    dir: assign(input.dir, {
      app: resolve(srcDir, appDir),
      assets: dirInput.assets === undefined ? 'assets' : dirInput.assets,
      layouts: dirInput.layouts === undefined ? 'layouts' : dirInput.layouts,
      middleware: dirInput.middleware === undefined ? 'middleware' : dirInput.middleware,
      modules: resolve(rootDir, string('dir.modules', dirInput.modules, 'modules')),
      pages: dirInput.pages === undefined ? 'pages' : dirInput.pages,
      plugins: dirInput.plugins === undefined ? 'plugins' : dirInput.plugins,
      shared: sharedDir,
      public: resolve(rootDir, string('dir.public', dirInput.public, 'public')),
    }),
    sharedDir,
  }
}

/**
 * `<rootDir>/app`, unless the project keeps its app files in `rootDir` itself. The default
 * directory names are checked, whatever `dir` is set to.
 */
function detectSrcDir (rootDir: string): string {
  const srcDir = resolve(rootDir, 'app')
  if (!existsSync(srcDir)) {
    return rootDir
  }

  if (readDir(srcDir).some(file => file !== 'spa-loading-template.html' && !file.startsWith('router.options'))) {
    return srcDir
  }
  for (const file of ['app.vue', 'App.vue']) {
    if (existsSync(resolve(rootDir, file))) {
      return rootDir
    }
  }
  for (const dir of SRC_DIR_MARKERS) {
    if (existsSync(resolve(rootDir, dir))) {
      return rootDir
    }
  }
  return srcDir
}

function readDir (dir: string): string[] {
  try {
    return readdirSync(dir)
  } catch {
    return []
  }
}

export function resolvePaths (input: RawConfig): PathOptions & SharedDirOptions {
  const layerDirs = resolveLayerDirs(input)
  const { rootDir } = layerDirs

  const workspaceDirInput = string('workspaceDir', input.workspaceDir, undefined)
  const buildDir = resolve(rootDir, string('buildDir', input.buildDir, '.nuxt'))
  const typesDirInput = string('typesDir', input.typesDir, undefined)
  const analyzeDirInput = string('analyzeDir', input.analyzeDir, undefined)

  const modulesDir = new Set([resolve(rootDir, 'node_modules')])
  if (Array.isArray(input.modulesDir)) {
    for (const dir of input.modulesDir) {
      if (dir && typeof dir === 'string') {
        modulesDir.add(resolve(rootDir, dir))
      }
    }
  }

  return {
    ...layerDirs,
    workspaceDir: workspaceDirInput ? resolve(rootDir, workspaceDirInput) : findWorkspaceDir(rootDir),
    buildDir,
    typesDir: typesDirInput ? resolve(rootDir, typesDirInput) : buildDir,
    modulesDir: [...modulesDir],
    analyzeDir: analyzeDirInput ? resolve(rootDir, analyzeDirInput) : resolve(buildDir, 'analyze'),
  }
}
