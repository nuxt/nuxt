import { execFileSync, spawnSync } from 'node:child_process'
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import process from 'node:process'
import { afterEach, describe, expect, it } from 'vitest'

import { findPreconditionErrors, syncNitroV3Server } from './sync-nitro-v3-server.ts'
import type { Mirror, PackageManifest, WorkspacePackage } from './sync-nitro-v3-server.ts'

const BASE_MIRRORS: Mirror[] = [
  { source: 'packages/nitro-server', target: 'packages/nitro-v3-server', kept: new Set(['package.json', '.main-ref', '.main-deferred']) },
  { source: 'packages/kit/src', target: 'packages/kit/src', kept: new Set() },
]

function makeSourcePackages (entries: Record<string, { dir: string, manifest: PackageManifest }>): Map<string, WorkspacePackage> {
  return new Map(Object.entries(entries).map(([name, { dir, manifest }]) => [name, { name, dir, manifest: { name, ...manifest } }]))
}

function makeTargetManifests (entries: Record<string, PackageManifest>): Map<string, PackageManifest> {
  return new Map(Object.entries(entries))
}

describe('findPreconditionErrors', () => {
  it('returns no errors when mirrored packages and workspace dependencies are satisfied', () => {
    const sourcePackages = makeSourcePackages({
      '@nuxt/nitro-server': {
        dir: 'packages/nitro-server',
        manifest: {
          dependencies: { '@nuxt/kit': 'workspace:*', 'defu': 'catalog:app-runtime' },
          peerDependencies: { nuxt: 'workspace:^' },
          devDependencies: { '@nuxt/schema': 'workspace:*', 'nuxt': 'workspace:*' },
        },
      },
      '@nuxt/kit': {
        dir: 'packages/kit',
        manifest: {
          peerDependencies: { '@nuxt/schema': '^3.0.0 || ^4.0.0 || ^5.0.0-0' },
          devDependencies: { '@nuxt/schema': 'workspace:*' },
        },
      },
      'nuxt': { dir: 'packages/nuxt', manifest: {} },
      '@nuxt/schema': { dir: 'packages/schema', manifest: {} },
    })
    const targetManifests = makeTargetManifests({
      'packages/nitro-v3-server': { name: '@nuxt/nitro-v3-server' },
      'packages/kit': { name: '@nuxt/kit' },
      'packages/nuxt': { name: 'nuxt' },
      'packages/schema': { name: '@nuxt/schema' },
    })

    expect(findPreconditionErrors(BASE_MIRRORS, sourcePackages, targetManifests, 'bac53c108d')).toStrictEqual([])
  })

  it('reports a needed workspace package with no mirror entry and no target manifest', () => {
    const sourcePackages = makeSourcePackages({
      '@nuxt/nitro-server': {
        dir: 'packages/nitro-server',
        manifest: {
          dependencies: {
            '@nuxt/kit': 'workspace:*',
            '@nuxt/nitro-compat': 'workspace:*',
          },
        },
      },
      '@nuxt/kit': { dir: 'packages/kit', manifest: {} },
      '@nuxt/nitro-compat': { dir: 'packages/nitro-compat', manifest: {} },
    })
    const targetManifests = makeTargetManifests({
      'packages/nitro-v3-server': { name: '@nuxt/nitro-v3-server' },
      'packages/kit': { name: '@nuxt/kit' },
    })

    const errors = findPreconditionErrors(BASE_MIRRORS, sourcePackages, targetManifests, '6953b65ca1')
    expect(errors).toHaveLength(1)
    expect(errors[0]).toContain('@nuxt/nitro-compat')
    expect(errors[0]).toContain('packages/nitro-compat')
    expect(errors[0]).toContain('MIRRORS')
    expect(errors[0]).toContain('package.json')
  })

  it('reports a needed workspace package that has a target manifest but no mirror entry', () => {
    const sourcePackages = makeSourcePackages({
      '@nuxt/nitro-server': {
        dir: 'packages/nitro-server',
        manifest: {
          dependencies: {
            '@nuxt/kit': 'workspace:*',
            '@nuxt/nitro-compat': 'workspace:*',
          },
        },
      },
      '@nuxt/kit': { dir: 'packages/kit', manifest: {} },
      '@nuxt/nitro-compat': { dir: 'packages/nitro-compat', manifest: {} },
    })
    const targetManifests = makeTargetManifests({
      'packages/nitro-v3-server': { name: '@nuxt/nitro-v3-server' },
      'packages/kit': { name: '@nuxt/kit' },
      'packages/nitro-compat': { name: '@nuxt/nitro-compat' },
    })

    const errors = findPreconditionErrors(BASE_MIRRORS, sourcePackages, targetManifests, '6953b65ca1')
    expect(errors).toHaveLength(1)
    expect(errors[0]).toContain('@nuxt/nitro-compat')
    expect(errors[0]).toContain('no mirror entry in `MIRRORS`')
    expect(errors[0]).not.toContain('no target `package.json` manifest')
  })

  it('reports a mirror entry whose target manifest is missing', () => {
    const mirrors: Mirror[] = [
      ...BASE_MIRRORS,
      { source: 'packages/nitro-compat', target: 'packages/nitro-compat', kept: new Set(['package.json']) },
    ]
    const sourcePackages = makeSourcePackages({
      '@nuxt/nitro-server': {
        dir: 'packages/nitro-server',
        manifest: {
          dependencies: {
            '@nuxt/kit': 'workspace:*',
            '@nuxt/nitro-compat': 'workspace:*',
          },
        },
      },
      '@nuxt/kit': { dir: 'packages/kit', manifest: {} },
      '@nuxt/nitro-compat': { dir: 'packages/nitro-compat', manifest: {} },
    })
    const targetManifests = makeTargetManifests({
      'packages/nitro-v3-server': { name: '@nuxt/nitro-v3-server' },
      'packages/kit': { name: '@nuxt/kit' },
    })

    const errors = findPreconditionErrors(mirrors, sourcePackages, targetManifests, '6953b65ca1')
    expect(errors).toHaveLength(1)
    expect(errors[0]).toContain('@nuxt/nitro-compat')
    expect(errors[0]).toContain('packages/nitro-compat/package.json')
  })

  it.each(['devDependencies', 'peerDependencies'] as const)('reports a workspace %s entry that has no target manifest', (field) => {
    const sourcePackages = makeSourcePackages({
      '@nuxt/nitro-server': {
        dir: 'packages/nitro-server',
        manifest: {
          dependencies: { '@nuxt/kit': 'workspace:*' },
          [field]: { '@nuxt/nitro-compat': 'workspace:*' },
        },
      },
      '@nuxt/kit': { dir: 'packages/kit', manifest: {} },
      '@nuxt/nitro-compat': { dir: 'packages/nitro-compat', manifest: {} },
    })
    const targetManifests = makeTargetManifests({
      'packages/nitro-v3-server': { name: '@nuxt/nitro-v3-server' },
      'packages/kit': { name: '@nuxt/kit' },
    })

    const errors = findPreconditionErrors(BASE_MIRRORS, sourcePackages, targetManifests, '6953b65ca1')
    expect(errors).toHaveLength(1)
    expect(errors[0]).toContain('@nuxt/nitro-compat')
    expect(errors[0]).toContain('no target `package.json` manifest')
  })

  it('reports transitive unmirrored workspace dependencies', () => {
    const sourcePackages = makeSourcePackages({
      '@nuxt/nitro-server': {
        dir: 'packages/nitro-server',
        manifest: {
          dependencies: {
            '@nuxt/kit': 'workspace:*',
            '@nuxt/nitro-compat': 'workspace:*',
          },
        },
      },
      '@nuxt/kit': { dir: 'packages/kit', manifest: {} },
      '@nuxt/nitro-compat': {
        dir: 'packages/nitro-compat',
        manifest: {
          dependencies: { '@nuxt/nitro-shared': 'workspace:*' },
        },
      },
      '@nuxt/nitro-shared': { dir: 'packages/nitro-shared', manifest: {} },
    })
    const targetManifests = makeTargetManifests({
      'packages/nitro-v3-server': { name: '@nuxt/nitro-v3-server' },
      'packages/kit': { name: '@nuxt/kit' },
    })

    const errors = findPreconditionErrors(BASE_MIRRORS, sourcePackages, targetManifests, '6953b65ca1')
    expect(errors).toHaveLength(2)
    expect(errors[0]).toContain('@nuxt/nitro-compat')
    expect(errors[1]).toContain('@nuxt/nitro-shared')
  })

  it.each([
    ['dependencies', 'workspace:*'],
    ['dependencies', '^1.0.0'],
    ['optionalDependencies', 'workspace:*'],
    ['optionalDependencies', '^1.0.0'],
  ] as const)('rejects an unmirrored source package in %s with specifier %s', (field, spec) => {
    const sourcePackages = makeSourcePackages({
      '@nuxt/nitro-server': {
        dir: 'packages/nitro-server',
        manifest: { [field]: { '@nuxt/nitro-compat': spec } },
      },
      '@nuxt/kit': { dir: 'packages/kit', manifest: {} },
      '@nuxt/nitro-compat': { dir: 'packages/nitro-compat', manifest: {} },
    })
    const targetManifests = makeTargetManifests({
      'packages/nitro-v3-server': { name: '@nuxt/nitro-v3-server' },
      'packages/kit': { name: '@nuxt/kit' },
    })

    const errors = findPreconditionErrors(BASE_MIRRORS, sourcePackages, targetManifests, '6953b65ca1')
    expect(errors).toHaveLength(1)
    expect(errors[0]).toContain('@nuxt/nitro-compat')
    expect(errors[0]).toContain('no mirror entry in `MIRRORS`')
    expect(errors[0]).toContain('no target `package.json` manifest')
  })

  it.each([false, true])('handles a missing source workspace dependency with target present=%s', (targetPresent) => {
    const sourcePackages = makeSourcePackages({
      '@nuxt/nitro-server': {
        dir: 'packages/nitro-server',
        manifest: { dependencies: { '@nuxt/nitro-compat': 'workspace:*' } },
      },
      '@nuxt/kit': { dir: 'packages/kit', manifest: {} },
    })
    const targetManifests = makeTargetManifests({
      'packages/nitro-v3-server': { name: '@nuxt/nitro-v3-server' },
      'packages/kit': { name: '@nuxt/kit' },
    })
    if (targetPresent) {
      targetManifests.set('packages/nitro-compat', { name: '@nuxt/nitro-compat' })
    }

    const errors = findPreconditionErrors(BASE_MIRRORS, sourcePackages, targetManifests, '6953b65ca1')
    if (targetPresent) {
      expect(errors).toStrictEqual([])
    } else {
      expect(errors).toHaveLength(1)
      expect(errors[0]).toContain('@nuxt/nitro-compat')
      expect(errors[0]).toContain('does not exist in `packages/`')
    }
  })
})

describe('syncNitroV3Server', () => {
  const dirs: string[] = []

  afterEach(() => {
    for (const dir of dirs.splice(0)) {
      rmSync(dir, { recursive: true, force: true })
    }
  })

  function writeFiles (root: string, files: Record<string, string | null>) {
    for (const [rel, content] of Object.entries(files)) {
      const full = join(root, rel)
      if (content === null) {
        rmSync(full, { force: true })
      } else {
        mkdirSync(dirname(full), { recursive: true })
        writeFileSync(full, content)
      }
    }
  }

  function createFixtureRepo ({ compat = false } = {}) {
    const repo = mkdtempSync(join(tmpdir(), 'sync-nitro-v3-test-'))
    dirs.push(repo)

    const git = (...args: string[]) => execFileSync(
      'git',
      ['-c', 'commit.gpgsign=false', '-c', 'user.name=Test', '-c', 'user.email=test@example.com', ...args],
      { cwd: repo, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] },
    ).trim()

    git('init', '-b', 'main')

    writeFiles(repo, {
      'packages/nitro-server/package.json': JSON.stringify({
        name: '@nuxt/nitro-server',
        dependencies: { '@nuxt/kit': 'workspace:*' },
        peerDependencies: { nuxt: 'workspace:^' },
        devDependencies: { '@nuxt/schema': 'workspace:*' },
      }, null, 2),
      'packages/nitro-server/src/index.ts': 'export const version = 1\n',
      'packages/nitro-server/src/old.ts': 'export const old = true\n',
      'packages/kit/package.json': JSON.stringify({ name: '@nuxt/kit' }, null, 2),
      'packages/kit/src/index.ts': 'export const kit = 1\n',
      'packages/nuxt/package.json': JSON.stringify({ name: 'nuxt' }, null, 2),
      'packages/schema/package.json': JSON.stringify({ name: '@nuxt/schema' }, null, 2),
      ...compat && {
        'packages/nitro-compat/package.json': JSON.stringify({ name: '@nuxt/nitro-compat', version: '5.0.0' }, null, 2),
        'packages/nitro-compat/src/index.ts': 'export const compat = true\n',
      },
    })
    git('add', '.')
    git('commit', '-m', 'base main')
    const baseMain = git('rev-parse', 'HEAD')

    git('checkout', '-b', '4.x')
    writeFiles(repo, {
      'packages/nitro-v3-server/package.json': JSON.stringify({
        name: '@nuxt/nitro-v3-server',
        dependencies: { '@nuxt/kit': 'workspace:*' },
        peerDependencies: { nuxt: 'workspace:^' },
        devDependencies: { '@nuxt/schema': 'workspace:*' },
      }, null, 2),
      'packages/nitro-v3-server/src/index.ts': 'export const version = 1\n',
      'packages/nitro-v3-server/src/old.ts': 'export const old = true\n',
      'packages/nitro-v3-server/.main-ref': `${baseMain}\n`,
      ...compat && {
        'packages/nitro-compat/package.json': JSON.stringify({ name: '@nuxt/nitro-compat', version: '4.0.0' }, null, 2),
        'packages/nitro-compat/src/index.ts': 'export const compat = true\n',
      },
    })
    git('add', '.')
    git('commit', '-m', 'base 4.x')

    function commitOnMain (message: string, files: Record<string, string | null>): string {
      git('checkout', 'main')
      writeFiles(repo, files)
      git('add', '-A')
      git('commit', '-m', message)
      const sha = git('rev-parse', 'HEAD')
      git('checkout', '4.x')
      return sha
    }

    return { repo, baseMain, commitOnMain }
  }

  it('refuses to sync and leaves .main-ref and files untouched when a needed package has no mirror entry', () => {
    const { repo, baseMain, commitOnMain } = createFixtureRepo()
    const badMain = commitOnMain('add nitro-compat', {
      'packages/nitro-compat/package.json': JSON.stringify({ name: '@nuxt/nitro-compat' }, null, 2),
      'packages/nitro-compat/src/index.ts': 'export const compat = true\n',
      'packages/nitro-server/package.json': JSON.stringify({
        name: '@nuxt/nitro-server',
        dependencies: {
          '@nuxt/kit': 'workspace:*',
          '@nuxt/nitro-compat': 'workspace:*',
        },
        peerDependencies: { nuxt: 'workspace:^' },
        devDependencies: { '@nuxt/schema': 'workspace:*' },
      }, null, 2),
      'packages/nitro-server/src/index.ts': 'export const version = 2\n',
      'packages/nitro-server/src/old.ts': null,
      'packages/kit/src/index.ts': 'export const kit = 2\n',
    })

    const logs: string[] = []
    expect(() => syncNitroV3Server({ repoRoot: repo, mirrors: BASE_MIRRORS, ref: badMain, check: false, log: msg => logs.push(msg) }))
      .toThrow(/@nuxt\/nitro-compat.*packages\/nitro-compat/)

    expect(readFileSync(join(repo, 'packages/nitro-v3-server/.main-ref'), 'utf8').trim()).toBe(baseMain)
    expect(readFileSync(join(repo, 'packages/nitro-v3-server/src/index.ts'), 'utf8')).toBe('export const version = 1\n')
    expect(existsSync(join(repo, 'packages/nitro-v3-server/src/old.ts'))).toBe(true)
    expect(readFileSync(join(repo, 'packages/kit/src/index.ts'), 'utf8')).toBe('export const kit = 1\n')

    expect(() => syncNitroV3Server({ repoRoot: repo, mirrors: BASE_MIRRORS, ref: badMain, check: true, log: msg => logs.push(msg) }))
      .toThrow(/@nuxt\/nitro-compat.*packages\/nitro-compat/)

    writeFiles(repo, {
      'packages/nitro-v3-server/.main-ref': `${badMain}\n`,
      'packages/nitro-v3-server/src/index.ts': 'export const version = 2\n',
      'packages/nitro-v3-server/src/old.ts': null,
      'packages/kit/src/index.ts': 'export const kit = 2\n',
    })
    expect(() => syncNitroV3Server({ repoRoot: repo, mirrors: BASE_MIRRORS, check: true, log: msg => logs.push(msg) }))
      .toThrow(/@nuxt\/nitro-compat.*packages\/nitro-compat/)
  })

  it('refuses to sync when a mirror entry has no target manifest', () => {
    const { repo, baseMain, commitOnMain } = createFixtureRepo()
    const nextMain = commitOnMain('add nitro-compat', {
      'packages/nitro-compat/package.json': JSON.stringify({ name: '@nuxt/nitro-compat' }, null, 2),
      'packages/nitro-compat/src/index.ts': 'export const compat = true\n',
      'packages/nitro-server/package.json': JSON.stringify({
        name: '@nuxt/nitro-server',
        dependencies: {
          '@nuxt/kit': 'workspace:*',
          '@nuxt/nitro-compat': 'workspace:*',
        },
        peerDependencies: { nuxt: 'workspace:^' },
        devDependencies: { '@nuxt/schema': 'workspace:*' },
      }, null, 2),
    })

    const mirrors: Mirror[] = [
      ...BASE_MIRRORS,
      { source: 'packages/nitro-compat', target: 'packages/nitro-compat', kept: new Set(['package.json']) },
    ]
    expect(() => syncNitroV3Server({ repoRoot: repo, ref: nextMain, mirrors, log: () => {} }))
      .toThrow(/packages\/nitro-compat\/package\.json/)
    expect(readFileSync(join(repo, 'packages/nitro-v3-server/.main-ref'), 'utf8').trim()).toBe(baseMain)
  })

  it('syncs files and updates .main-ref when preconditions hold', () => {
    const { repo, baseMain, commitOnMain } = createFixtureRepo()
    const nextMain = commitOnMain('update nitro-server and kit', {
      'packages/nitro-server/src/index.ts': 'export const version = 2\n',
      'packages/nitro-server/src/old.ts': null,
      'packages/kit/src/index.ts': 'export const kit = 2\n',
    })

    const checkBefore = syncNitroV3Server({ repoRoot: repo, mirrors: BASE_MIRRORS, ref: nextMain, check: true, log: () => {} })
    expect(checkBefore).toStrictEqual({ commit: nextMain, drift: 3 })
    expect(readFileSync(join(repo, 'packages/nitro-v3-server/.main-ref'), 'utf8').trim()).toBe(baseMain)
    expect(readFileSync(join(repo, 'packages/nitro-v3-server/src/index.ts'), 'utf8')).toBe('export const version = 1\n')

    const synced = syncNitroV3Server({ repoRoot: repo, mirrors: BASE_MIRRORS, ref: nextMain, check: false, log: () => {} })
    expect(synced).toStrictEqual({ commit: nextMain, drift: 3 })
    expect(readFileSync(join(repo, 'packages/nitro-v3-server/.main-ref'), 'utf8').trim()).toBe(nextMain)
    expect(readFileSync(join(repo, 'packages/nitro-v3-server/src/index.ts'), 'utf8')).toBe('export const version = 2\n')
    expect(existsSync(join(repo, 'packages/nitro-v3-server/src/old.ts'))).toBe(false)
    expect(readFileSync(join(repo, 'packages/kit/src/index.ts'), 'utf8')).toBe('export const kit = 2\n')

    const checkAfter = syncNitroV3Server({ repoRoot: repo, mirrors: BASE_MIRRORS, check: true, log: () => {} })
    expect(checkAfter).toStrictEqual({ commit: nextMain, drift: 0 })
  })

  it('mirrors nitro-compat by default and keeps its own package.json', () => {
    const { repo, commitOnMain } = createFixtureRepo({ compat: true })
    const nextMain = commitOnMain('update nitro-compat', {
      'packages/nitro-compat/package.json': JSON.stringify({ name: '@nuxt/nitro-compat', version: '5.1.0' }, null, 2),
      'packages/nitro-compat/src/index.ts': 'export const compat = 2\n',
    })

    const synced = syncNitroV3Server({ repoRoot: repo, ref: nextMain, log: () => {} })
    expect(synced).toStrictEqual({ commit: nextMain, drift: 1 })
    expect(readFileSync(join(repo, 'packages/nitro-compat/src/index.ts'), 'utf8')).toBe('export const compat = 2\n')
    expect(JSON.parse(readFileSync(join(repo, 'packages/nitro-compat/package.json'), 'utf8')).version).toBe('4.0.0')
  })

  it('evaluates preconditions after reverting deferred commits', () => {
    const { repo, commitOnMain } = createFixtureRepo()
    const compatCommit = commitOnMain('add nitro-compat', {
      'packages/nitro-compat/package.json': JSON.stringify({ name: '@nuxt/nitro-compat' }, null, 2),
      'packages/nitro-compat/src/index.ts': 'export const compat = true\n',
      'packages/nitro-server/package.json': JSON.stringify({
        name: '@nuxt/nitro-server',
        dependencies: {
          '@nuxt/kit': 'workspace:*',
          '@nuxt/nitro-compat': 'workspace:*',
        },
        peerDependencies: { nuxt: 'workspace:^' },
        devDependencies: { '@nuxt/schema': 'workspace:*' },
      }, null, 2),
      'packages/nitro-server/src/index.ts': 'export const version = 2\n',
    })
    const followUp = commitOnMain('update kit', {
      'packages/kit/src/index.ts': 'export const kit = 2\n',
    })

    writeFiles(repo, {
      'packages/nitro-v3-server/.main-deferred': `${compatCommit} add nitro-compat\n`,
    })

    const logs: string[] = []
    const synced = syncNitroV3Server({ repoRoot: repo, mirrors: BASE_MIRRORS, ref: followUp, check: false, log: msg => logs.push(msg) })
    expect(synced).toStrictEqual({ commit: followUp, drift: 1 })
    expect(readFileSync(join(repo, 'packages/nitro-v3-server/.main-ref'), 'utf8').trim()).toBe(followUp)
    expect(readFileSync(join(repo, 'packages/nitro-v3-server/src/index.ts'), 'utf8')).toBe('export const version = 1\n')
    expect(readFileSync(join(repo, 'packages/kit/src/index.ts'), 'utf8')).toBe('export const kit = 2\n')
    expect(logs.join('\n')).not.toContain('Dependencies differ')
    expect(logs.join('\n')).not.toContain('missing')
  })

  function setupShiftedContext () {
    const { repo, commitOnMain } = createFixtureRepo()
    const lines = ['export const a = 1', 'export const b = 2', 'export const c = 3', 'export const d = 4', 'export const e = 5', 'export const f = 6', 'export const g = 7']
    const source = (entries: string[]) => `${entries.join('\n')}\n`
    commitOnMain('lay out the file', { 'packages/nitro-server/src/index.ts': source(lines) })
    const inserted = commitOnMain('insert a line', {
      'packages/nitro-server/src/index.ts': source([...lines.slice(0, 3), 'export const inserted = true', ...lines.slice(3)]),
    })
    // two lines below the deferred hunk, so a full-context revert no longer matches
    const followUp = commitOnMain('change a line below', {
      'packages/nitro-server/src/index.ts': source([...lines.slice(0, 3), 'export const inserted = true', 'export const d = 4', 'export const e = 40', ...lines.slice(5)]),
    })
    return { repo, inserted, followUp }
  }

  it('fails on a deferred commit whose context has shifted, and asks for the marker', () => {
    const { repo, inserted, followUp } = setupShiftedContext()
    writeFiles(repo, { 'packages/nitro-v3-server/.main-deferred': `${inserted} insert a line\n` })

    expect(() => syncNitroV3Server({ repoRoot: repo, mirrors: BASE_MIRRORS, ref: followUp, check: false, log: () => {} }))
      .toThrow(/no longer reverts cleanly[\s\S]*mark it \[fuzz\]/)
  })

  it('reverts the same commit when its entry is marked [fuzz]', () => {
    const { repo, inserted, followUp } = setupShiftedContext()
    writeFiles(repo, { 'packages/nitro-v3-server/.main-deferred': `${inserted} [fuzz] insert a line\n` })

    const synced = syncNitroV3Server({ repoRoot: repo, mirrors: BASE_MIRRORS, ref: followUp, check: false, log: () => {} })
    expect(synced).toStrictEqual({ commit: followUp, drift: 1 })
    expect(readFileSync(join(repo, 'packages/nitro-v3-server/src/index.ts'), 'utf8')).not.toContain('inserted')
  })

  it('reverts an unmarked entry with full context when nothing has shifted', () => {
    const { repo, inserted } = setupShiftedContext()
    writeFiles(repo, { 'packages/nitro-v3-server/.main-deferred': `${inserted} insert a line\n` })

    const synced = syncNitroV3Server({ repoRoot: repo, mirrors: BASE_MIRRORS, ref: inserted, check: false, log: () => {} })
    expect(synced).toStrictEqual({ commit: inserted, drift: 1 })
    expect(readFileSync(join(repo, 'packages/nitro-v3-server/src/index.ts'), 'utf8')).not.toContain('inserted')
  })

  it('reverts a deferred commit into the file main has since moved its hunks to', () => {
    const { repo, commitOnMain } = createFixtureRepo()
    const removed = commitOnMain('add the legacy option', {
      'packages/nitro-server/src/index.ts': 'export const version = 1\nexport const legacy = false\n',
    })
    const followUp = commitOnMain('move index into bundle', {
      'packages/nitro-server/src/index.ts': 'export const version = 1\n',
      'packages/nitro-server/src/bundle.ts': 'export const version = 1\nexport const legacy = false\n',
    })
    writeFiles(repo, {
      'packages/nitro-v3-server/.main-deferred': `${removed} [moved packages/nitro-server/src/index.ts=packages/nitro-server/src/bundle.ts]\n`,
    })

    const synced = syncNitroV3Server({ repoRoot: repo, mirrors: BASE_MIRRORS, ref: followUp, check: false, log: () => {} })
    expect(synced).toStrictEqual({ commit: followUp, drift: 1 })
    expect(readFileSync(join(repo, 'packages/nitro-v3-server/src/bundle.ts'), 'utf8')).toBe('export const version = 1\n')
  })

  it('keeps reverting against the original file until the moved-to file exists at the synced commit', () => {
    const { repo, commitOnMain } = createFixtureRepo()
    const removed = commitOnMain('add the legacy option', {
      'packages/nitro-server/src/index.ts': 'export const version = 1\nexport const legacy = false\n',
    })
    writeFiles(repo, {
      'packages/nitro-v3-server/.main-deferred': `${removed} [moved packages/nitro-server/src/index.ts=packages/nitro-server/src/bundle.ts]\n`,
    })

    const synced = syncNitroV3Server({ repoRoot: repo, mirrors: BASE_MIRRORS, ref: removed, check: false, log: () => {} })
    expect(synced).toStrictEqual({ commit: removed, drift: 0 })
    expect(readFileSync(join(repo, 'packages/nitro-v3-server/src/index.ts'), 'utf8')).toBe('export const version = 1\n')
  })

  it('fails when a [moved] marker names a file the deferred commit does not change', () => {
    const { repo, commitOnMain } = createFixtureRepo()
    const next = commitOnMain('update kit', {
      'packages/kit/src/index.ts': 'export const kit = 2\n',
    })
    writeFiles(repo, {
      'packages/nitro-v3-server/.main-deferred': `${next} [moved packages/nitro-server/src/index.ts=packages/nitro-server/src/bundle.ts]\n`,
    })

    expect(() => syncNitroV3Server({ repoRoot: repo, mirrors: BASE_MIRRORS, ref: next, check: false, log: () => {} }))
      .toThrow(/moves `packages\/nitro-server\/src\/index\.ts`/)
  })

  it('reverts a subpath mirror manifest when a deferred commit changes kit dependencies', () => {
    const { repo, commitOnMain } = createFixtureRepo()
    const kitDepCommit = commitOnMain('add kit-helper dep to kit', {
      'packages/kit-helper/package.json': JSON.stringify({ name: '@nuxt/kit-helper' }, null, 2),
      'packages/kit-helper/src/index.ts': 'export const helper = true\n',
      'packages/kit/package.json': JSON.stringify({
        name: '@nuxt/kit',
        dependencies: { '@nuxt/kit-helper': 'workspace:*' },
      }, null, 2),
      'packages/kit/src/index.ts': 'export const kit = 2\n',
    })
    const followUp = commitOnMain('update nitro-server', {
      'packages/nitro-server/src/index.ts': 'export const version = 2\n',
    })

    expect(() => syncNitroV3Server({ repoRoot: repo, mirrors: BASE_MIRRORS, ref: followUp, check: false, log: () => {} }))
      .toThrow(/@nuxt\/kit-helper.*packages\/kit-helper/)

    writeFiles(repo, {
      'packages/nitro-v3-server/.main-deferred': `${kitDepCommit} add kit-helper dep to kit\n`,
    })

    const synced = syncNitroV3Server({ repoRoot: repo, mirrors: BASE_MIRRORS, ref: followUp, check: false, log: () => {} })
    expect(synced).toStrictEqual({ commit: followUp, drift: 1 })
    expect(readFileSync(join(repo, 'packages/nitro-v3-server/.main-ref'), 'utf8').trim()).toBe(followUp)
    expect(readFileSync(join(repo, 'packages/nitro-v3-server/src/index.ts'), 'utf8')).toBe('export const version = 2\n')
    expect(readFileSync(join(repo, 'packages/kit/src/index.ts'), 'utf8')).toBe('export const kit = 1\n')
    expect(existsSync(join(repo, 'packages/kit/src/package.json'))).toBe(false)
  })

  it('exits non-zero from the CLI on drift or unmet preconditions and zero when clean', () => {
    const { repo, baseMain, commitOnMain } = createFixtureRepo({ compat: true })
    const badMain = commitOnMain('add nitro-shared', {
      'packages/nitro-shared/package.json': JSON.stringify({ name: '@nuxt/nitro-shared' }, null, 2),
      'packages/nitro-shared/src/index.ts': 'export const shared = true\n',
      'packages/nitro-compat/package.json': JSON.stringify({
        name: '@nuxt/nitro-compat',
        version: '5.0.0',
        dependencies: { '@nuxt/nitro-shared': 'workspace:*' },
      }, null, 2),
    })

    mkdirSync(join(repo, 'scripts'), { recursive: true })
    copyFileSync(resolve(import.meta.dirname, 'sync-nitro-v3-server.ts'), join(repo, 'scripts/sync-nitro-v3-server.ts'))

    const okCheck = spawnSync(process.execPath, ['scripts/sync-nitro-v3-server.ts', '--check'], { cwd: repo, encoding: 'utf8' })
    expect(okCheck.status).toBe(0)

    writeFiles(repo, { 'packages/kit/src/index.ts': 'export const kit = 999\n' })
    const driftCheck = spawnSync(process.execPath, ['scripts/sync-nitro-v3-server.ts', '--check'], { cwd: repo, encoding: 'utf8' })
    expect(driftCheck.status).toBe(1)
    expect(driftCheck.stdout).toContain('1 changed, 0 removed')
    writeFiles(repo, { 'packages/kit/src/index.ts': 'export const kit = 1\n' })

    const badCheck = spawnSync(process.execPath, ['scripts/sync-nitro-v3-server.ts', badMain, '--check'], { cwd: repo, encoding: 'utf8' })
    expect(badCheck.status).not.toBe(0)
    expect(badCheck.stderr).toContain('@nuxt/nitro-shared')

    const badWrite = spawnSync(process.execPath, ['scripts/sync-nitro-v3-server.ts', badMain], { cwd: repo, encoding: 'utf8' })
    expect(badWrite.status).not.toBe(0)
    expect(badWrite.stderr).toContain('@nuxt/nitro-shared')
    expect(readFileSync(join(repo, 'packages/nitro-v3-server/.main-ref'), 'utf8').trim()).toBe(baseMain)
  })
})
