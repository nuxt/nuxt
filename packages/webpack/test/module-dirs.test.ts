import { mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { pathToFileURL } from 'node:url'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { resolve } from 'pathe'
import { packageDependencyDirs, resolveModuleDirs } from '../src/utils/module-dirs.ts'

describe('packageDependencyDirs', () => {
  let root: string

  beforeAll(() => {
    root = mkdtempSync(resolve(tmpdir(), 'nuxt-webpack-base-'))

    // isolated pnpm layout: dependencies are symlinked beside the package in its group
    const pnpmGroup = resolve(root, 'isolated/node_modules/.pnpm/pkg@1.0.0/node_modules')
    mkdirSync(resolve(pnpmGroup, 'pkg/dist'), { recursive: true })
    mkdirSync(resolve(pnpmGroup, 'dependency'), { recursive: true })
    writeFileSync(resolve(pnpmGroup, 'pkg/package.json'), '{}')
    writeFileSync(resolve(pnpmGroup, 'pkg/dist/index.mjs'), '')

    // hoisted/workspace layout: dependencies live in the package's own node_modules
    const workspacePkg = resolve(root, 'workspace/packages/pkg')
    mkdirSync(resolve(workspacePkg, 'dist'), { recursive: true })
    mkdirSync(resolve(workspacePkg, 'node_modules/dependency'), { recursive: true })
    writeFileSync(resolve(workspacePkg, 'package.json'), '{}')
    writeFileSync(resolve(workspacePkg, 'dist/index.mjs'), '')
  })

  afterAll(() => {
    rmSync(root, { force: true, recursive: true })
  })

  it('resolves the pnpm group directory holding the package and its dependencies', () => {
    const pnpmGroup = resolve(root, 'isolated/node_modules/.pnpm/pkg@1.0.0/node_modules')
    expect(packageDependencyDirs(resolve(pnpmGroup, 'pkg/dist/index.mjs'))).toEqual([pnpmGroup])
  })

  it('resolves the package\'s own node_modules in a hoisted/workspace layout', () => {
    const workspacePkg = resolve(root, 'workspace/packages/pkg')
    expect(packageDependencyDirs(resolve(workspacePkg, 'dist/index.mjs'))).toEqual([
      resolve(workspacePkg, 'node_modules'),
    ])
  })

  it('returns nothing when the entry cannot be resolved', () => {
    expect(packageDependencyDirs(undefined)).toEqual([])
  })

  it('omits directories that do not exist', () => {
    const workspacePkg = resolve(root, 'workspace/packages/no-deps')
    mkdirSync(resolve(workspacePkg, 'dist'), { recursive: true })
    writeFileSync(resolve(workspacePkg, 'package.json'), '{}')
    writeFileSync(resolve(workspacePkg, 'dist/index.mjs'), '')
    expect(packageDependencyDirs(resolve(workspacePkg, 'dist/index.mjs'))).toEqual([])
  })
})

describe('resolveModuleDirs', () => {
  let root: string

  beforeAll(() => {
    root = realpathSync(mkdtempSync(resolve(tmpdir(), 'nuxt-module-dirs-')))

    // only direct dependencies are linked at the app root under pnpm's isolated layout
    mkdirSync(resolve(root, 'node_modules/@nuxt'), { recursive: true })
    for (const [group, name] of [['nuxt@1.0.0', 'nuxt'], ['builder@1.0.0', '@nuxt/builder']] as const) {
      const pkg = resolve(root, 'node_modules/.pnpm', group, 'node_modules', name)
      mkdirSync(pkg, { recursive: true })
      writeFileSync(resolve(pkg, 'package.json'), JSON.stringify({ name }))
      symlinkSync(pkg, resolve(root, 'node_modules', name), 'junction')
    }
  })

  afterAll(() => {
    rmSync(root, { force: true, recursive: true })
  })

  it('searches the dependencies of nuxt and the builder after the project in an isolated layout', () => {
    const modulesDir = [resolve(root, 'node_modules')]
    const nuxtDeps = resolve(root, 'node_modules/.pnpm/nuxt@1.0.0/node_modules')
    const builderDeps = resolve(root, 'node_modules/.pnpm/builder@1.0.0/node_modules')
    const builderURL = pathToFileURL(resolve(builderDeps, '@nuxt/builder/dist/index.mjs')).href

    expect(resolveModuleDirs(modulesDir, builderURL)).toEqual({
      resolveModules: ['node_modules', ...modulesDir, nuxtDeps, builderDeps],
      resolveLoaderModules: ['node_modules', ...modulesDir, builderDeps],
    })
  })
})
