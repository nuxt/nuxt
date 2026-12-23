import { mkdir, mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'pathe'
import type { Nuxt } from '@nuxt/schema'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'

import { getBuildCacheDir } from '../src/internal/build-cache.ts'

function createNuxt (options: { workspaceDir: string, rootDir?: string, modulesDir?: string[] }): Nuxt {
  return {
    options: {
      workspaceDir: options.workspaceDir,
      rootDir: options.rootDir ?? options.workspaceDir,
      modulesDir: options.modulesDir ?? [],
    },
  } as unknown as Nuxt
}

describe('getBuildCacheDir', () => {
  let tmpDir: string

  beforeEach(async () => {
    tmpDir = await mkdtemp(join(tmpdir(), 'nuxt-build-cache-dir-'))
  })

  afterEach(async () => {
    await rm(tmpDir, { recursive: true, force: true })
  })

  it('uses `<workspaceDir>/node_modules` when it exists', async () => {
    const outerNodeModules = join(tmpDir, 'node_modules')
    const workspaceDir = join(tmpDir, 'workspace')
    const workspaceNodeModules = join(workspaceDir, 'node_modules')
    await mkdir(outerNodeModules, { recursive: true })
    await mkdir(workspaceNodeModules, { recursive: true })

    const nuxt = createNuxt({
      workspaceDir,
      rootDir: join(workspaceDir, 'app'),
      modulesDir: [outerNodeModules, workspaceNodeModules],
    })

    expect(getBuildCacheDir(nuxt)).toBe(join(workspaceNodeModules, '.cache/nuxt/builds'))
  })

  it('falls back to `<workspaceDir>/node_modules` when `workspaceDir` has no `node_modules` and no valid fallback exists', async () => {
    const workspaceDir = join(tmpDir, 'packages/vite/test/fixture')
    const siblingPackageNodeModules = join(tmpDir, 'packages/nuxt/node_modules')
    const viteSrcDir = join(tmpDir, 'packages/vite/src')
    await mkdir(workspaceDir, { recursive: true })
    await mkdir(siblingPackageNodeModules, { recursive: true })
    await mkdir(viteSrcDir, { recursive: true })

    const nuxt = createNuxt({
      workspaceDir,
      modulesDir: [
        join(workspaceDir, 'node_modules'),
        siblingPackageNodeModules,
        viteSrcDir,
      ],
    })

    expect(getBuildCacheDir(nuxt)).toBe(join(workspaceDir, 'node_modules/.cache/nuxt/builds'))
  })

  it('ignores non-`node_modules` entries in `modulesDir` even when they are ancestors of `workspaceDir`', async () => {
    const ancestorDir = join(tmpDir, 'parent')
    const workspaceDir = join(ancestorDir, 'app')
    await mkdir(workspaceDir, { recursive: true })

    const nuxt = createNuxt({
      workspaceDir,
      modulesDir: [ancestorDir, workspaceDir, join(workspaceDir, 'src')],
    })

    expect(getBuildCacheDir(nuxt)).toBe(join(workspaceDir, 'node_modules/.cache/nuxt/builds'))
  })

  it('uses the closest existing ancestor `node_modules` of `workspaceDir` from `modulesDir`', async () => {
    const outerNodeModules = join(tmpDir, 'node_modules')
    const monorepoDir = join(tmpDir, 'monorepo')
    const monorepoNodeModules = join(monorepoDir, 'node_modules')
    const workspaceDir = join(monorepoDir, 'packages/app')
    await mkdir(outerNodeModules, { recursive: true })
    await mkdir(monorepoNodeModules, { recursive: true })
    await mkdir(workspaceDir, { recursive: true })

    const nuxt = createNuxt({
      workspaceDir,
      modulesDir: [
        join(workspaceDir, 'node_modules'),
        outerNodeModules,
        `${monorepoNodeModules}/`,
      ],
    })

    expect(getBuildCacheDir(nuxt)).toBe(join(monorepoNodeModules, '.cache/nuxt/builds'))
  })

  it('uses `<rootDir>/node_modules` when `workspaceDir` has no `node_modules`', async () => {
    const workspaceDir = join(tmpDir, 'repo')
    const rootDir = join(workspaceDir, 'frontend')
    const sourceDir = join(workspaceDir, 'src')
    const rootNodeModules = join(rootDir, 'node_modules')
    const nestedNodeModules = join(rootNodeModules, 'nuxt/node_modules')
    const viteDistDir = join(rootNodeModules, '@nuxt/vite-builder/dist')
    await mkdir(sourceDir, { recursive: true })
    await mkdir(nestedNodeModules, { recursive: true })
    await mkdir(viteDistDir, { recursive: true })

    const nuxt = createNuxt({
      workspaceDir,
      rootDir,
      modulesDir: [
        sourceDir,
        rootNodeModules,
        join(workspaceDir, 'node_modules'),
        nestedNodeModules,
        viteDistDir,
      ],
    })

    expect(getBuildCacheDir(nuxt)).toBe(join(rootNodeModules, '.cache/nuxt/builds'))
  })

  it('prefers an ancestor `node_modules` over a project `node_modules` regardless of `modulesDir` order', async () => {
    const ancestorNodeModules = join(tmpDir, 'node_modules')
    const workspaceDir = join(tmpDir, 'repo')
    const rootDir = join(workspaceDir, 'app')
    const projectNodeModules = join(rootDir, 'node_modules')
    await mkdir(ancestorNodeModules, { recursive: true })
    await mkdir(projectNodeModules, { recursive: true })

    for (const modulesDir of [
      [projectNodeModules, ancestorNodeModules],
      [ancestorNodeModules, projectNodeModules],
    ]) {
      expect(getBuildCacheDir(createNuxt({ workspaceDir, rootDir, modulesDir }))).toBe(join(ancestorNodeModules, '.cache/nuxt/builds'))
    }
  })

  it('uses an existing `node_modules` between `workspaceDir` and `rootDir` while ignoring sibling layers', async () => {
    const workspaceDir = join(tmpDir, 'repo')
    const rootDir = join(workspaceDir, 'apps/frontend')
    const appsNodeModules = join(workspaceDir, 'apps/node_modules')
    const frontendNodeModules = join(rootDir, 'node_modules')
    const siblingLayerNodeModules = join(workspaceDir, 'ui/node_modules')
    await mkdir(appsNodeModules, { recursive: true })
    await mkdir(frontendNodeModules, { recursive: true })
    await mkdir(siblingLayerNodeModules, { recursive: true })

    const nuxt = createNuxt({
      workspaceDir,
      rootDir,
      modulesDir: [
        siblingLayerNodeModules,
        frontendNodeModules,
        appsNodeModules,
      ],
    })

    expect(getBuildCacheDir(nuxt)).toBe(join(appsNodeModules, '.cache/nuxt/builds'))
  })

  it('ignores nested `node_modules` inside another `node_modules` directory', async () => {
    const workspaceDir = join(tmpDir, 'node_modules/nuxt/app')
    const nestedNodeModules = join(tmpDir, 'node_modules/nuxt/node_modules')
    await mkdir(workspaceDir, { recursive: true })
    await mkdir(nestedNodeModules, { recursive: true })

    const nuxt = createNuxt({
      workspaceDir,
      modulesDir: [nestedNodeModules],
    })

    expect(getBuildCacheDir(nuxt)).toBe(join(workspaceDir, 'node_modules/.cache/nuxt/builds'))
  })

  it('rejects unrelated fallbacks when `rootDir` is missing', async () => {
    const workspaceDir = join(tmpDir, 'minimal')
    const unrelatedNodeModules = join(tmpDir, 'other/node_modules')
    await mkdir(unrelatedNodeModules, { recursive: true })
    const nuxt = { options: { workspaceDir, modulesDir: [unrelatedNodeModules] } } as unknown as Nuxt

    expect(getBuildCacheDir(nuxt)).toBe(join(workspaceDir, 'node_modules/.cache/nuxt/builds'))
  })
})
