import process from 'node:process'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'

import { ALL_CHECKS, canary, deferredCommits, enclosingWorkspace, fetchCommits, parseArgs, parseChecks, resolveSource, runTypecheckLegs, runtimeProjects, typecheckLegs } from './canary-4x-sync.ts'

describe('the canary arguments', () => {
  it('reads the tree, the refs and the checks', () => {
    expect(parseArgs(['/tmp/4x', '--main-ref', 'abc123', '--4x-ref', '4.x', '--from', 'https://example.com/nuxt.git', '--checks', 'sync,typecheck'])).toEqual({
      dir: '/tmp/4x',
      mainRef: 'abc123',
      fourXRef: '4.x',
      from: 'https://example.com/nuxt.git',
      checks: ['sync', 'typecheck'],
    })
  })

  it('accepts a value attached to its flag', () => {
    expect(parseArgs(['/tmp/4x', '--checks=runtime']).checks).toEqual(['runtime'])
  })

  it('defaults the directory to the working directory', () => {
    expect(parseArgs(['4x']).dir).toBe(join(process.cwd(), '4x'))
  })

  it('requires exactly one directory', () => {
    expect(() => parseArgs([])).toThrow(/one directory/)
    expect(() => parseArgs(['/tmp/a', '/tmp/b'])).toThrow(/one directory/)
  })

  it('rejects what it does not know', () => {
    expect(() => parseArgs(['/tmp/4x', '--nope'])).toThrow(/Unknown option/)
    expect(() => parseArgs(['/tmp/4x', '--main-ref'])).toThrow(/needs a value/)
    expect(() => parseArgs(['/tmp/4x', '--checks', 'sync,lint'])).toThrow(/Unknown check/)
  })

  it('rejects an empty checks selection', () => {
    expect(() => parseArgs(['/tmp/4x', '--checks', ''])).toThrow(/at least one/)
    expect(() => parseArgs(['/tmp/4x', '--checks=,'])).toThrow(/at least one/)
  })
})

describe('parseChecks', () => {
  it('keeps the canonical order and drops the checks left out', () => {
    expect(parseChecks('runtime,sync')).toEqual(['sync', 'runtime'])
    expect(parseChecks(' sync ')).toEqual(['sync'])
    expect(ALL_CHECKS).toEqual(['sync', 'typecheck', 'runtime'])
  })
})

describe('runtimeProjects', () => {
  it('runs the projects every 4.x has', () => {
    expect(runtimeProjects('')).toEqual([
      'unit',
      'unit-nitro-v3',
      'fixtures:nitro3-*',
      'fixtures:vite-dev-default-manifest-on-json',
      'fixtures:vite-built-default-manifest-on-json',
    ])
  })

  it('adds the nitropack-server leg once the matrix names that package', () => {
    const entry = 'serverBuilder: \'@nuxt/nitropack-server\''
    expect(runtimeProjects(entry).at(-1)).toBe('fixtures:*nitropack-server')
    expect(runtimeProjects('@nuxt/nitropack-server')).toEqual(runtimeProjects(''))
  })
})

describe('resolveSource', () => {
  it('resolves a relative path against the directory the script was invoked from', () => {
    expect(resolveSource('.')).toBe(process.cwd())
    expect(resolveSource('../nuxt')).toBe(join(process.cwd(), '..', 'nuxt'))
    expect(resolveSource('nuxt')).toBe(join(process.cwd(), 'nuxt'))
  })

  it('leaves an absolute path and a repository URL alone', () => {
    for (const source of ['/tmp/nuxt', 'https://github.com/nuxt/nuxt.git', 'file:///tmp/nuxt', 'git@github.com:nuxt/nuxt.git', 'github.com:nuxt/nuxt.git']) {
      expect(resolveSource(source)).toBe(source)
    }
  })

  it('resolves a relative origin against the checkout that holds it', () => {
    expect(resolveSource('../remote.git', '/tmp/checkout')).toBe('/tmp/remote.git')
    expect(resolveSource('https://github.com/nuxt/nuxt.git', '/tmp/checkout')).toBe('https://github.com/nuxt/nuxt.git')
  })
})

describe('deferredCommits', () => {
  it('reads the commits 4.x holds back, and nothing else', () => {
    const dir = mkdtempSync(join(tmpdir(), 'canary-4x-deferred-'))
    mkdirSync(join(dir, 'packages', 'nitro-v3-server'), { recursive: true })
    writeFileSync(join(dir, 'packages', 'nitro-v3-server', '.main-deferred'), [
      '# held back until 4.8',
      '',
      'b445440ad6b7a4d81b09a754070b2ef7224e635e feat(kit,schema)!: reject untyped module schemas in types',
      'c613d80ab11c2b0cb42559ffc1d3ffb1cc71ffae [fuzz] feat(nitro)!: stop scanning server/modules by default (#37514)',
      'deadbeef not a full sha',
      '',
    ].join('\n'))
    expect(deferredCommits(dir)).toEqual([
      'b445440ad6b7a4d81b09a754070b2ef7224e635e',
      'c613d80ab11c2b0cb42559ffc1d3ffb1cc71ffae',
    ])
  })

  it('reads nothing from a tree without the file', () => {
    expect(deferredCommits(mkdtempSync(join(tmpdir(), 'canary-4x-deferred-')))).toEqual([])
  })
})

describe('fetchCommits', () => {
  it('takes the deferred commits only when the sync runs', () => {
    const main = 'c'.repeat(40)
    const deferred = ['a'.repeat(40), 'b'.repeat(40)]
    expect(fetchCommits(main, deferred, ['sync', 'typecheck'])).toEqual([main, ...deferred])
    expect(fetchCommits(main, deferred, ['typecheck'])).toEqual([main])
  })
})

describe('the typecheck check', () => {
  it('splits the typecheck script into one command per program', () => {
    expect(typecheckLegs('vue-tsc --noEmit && vue-tsc --noEmit -p tsconfig.nitro-v3.json')).toEqual([
      ['vue-tsc', '--noEmit'],
      ['vue-tsc', '--noEmit', '-p', 'tsconfig.nitro-v3.json'],
    ])
    expect(typecheckLegs('vue-tsc --noEmit')).toEqual([['vue-tsc', '--noEmit']])
  })

  it('keeps a quoted `&&` inside one command', () => {
    expect(typecheckLegs('sh -c "a && b" && vue-tsc --noEmit')).toEqual([
      ['sh', '-c', 'a && b'],
      ['vue-tsc', '--noEmit'],
    ])
  })

  it('refuses a script with nothing to run', () => {
    expect(() => typecheckLegs('  ')).toThrow(/no command/)
  })

  it('reports every program that fails, not just the first', () => {
    const dir = mkdtempSync(join(tmpdir(), 'canary-4x-typecheck-'))
    const ran = join(dir, 'ran.log')
    writeFileSync(join(dir, 'fail.cjs'), `require('node:fs').appendFileSync(${JSON.stringify(ran)}, process.argv[2] + '\\n')\nprocess.exit(1)\n`)
    writeFileSync(join(dir, 'package.json'), JSON.stringify({ scripts: { typecheck: 'node fail.cjs first && node fail.cjs second' } }))

    expect(() => runTypecheckLegs({ dir, log: () => {} })).toThrow('2 of 2 `typecheck` legs failed: node fail.cjs first, node fail.cjs second')
    expect(readFileSync(ran, 'utf8').trim().split('\n')).toEqual(['first', 'second'])
  })

  it('refuses a tree with no typecheck script', () => {
    const dir = mkdtempSync(join(tmpdir(), 'canary-4x-typecheck-'))
    writeFileSync(join(dir, 'package.json'), JSON.stringify({ scripts: {} }))
    expect(() => runTypecheckLegs({ dir, log: () => {} })).toThrow(/no `typecheck` script/)
  })
})

describe('canary', () => {
  it('refuses to export over a directory that is in use', () => {
    const dir = mkdtempSync(join(tmpdir(), 'canary-4x-test-'))
    writeFileSync(join(dir, 'package.json'), '{}')
    expect(() => canary({ dir, fourXRef: '4.x', log: () => {} })).toThrow(/is not empty/)
  })

  it('refuses a directory without a 4.x tree', () => {
    expect(() => canary({ dir: join(tmpdir(), 'canary-4x-test-missing'), log: () => {}, checks: ['sync'] })).toThrow(/holds no 4.x tree/)
  })

  it('refuses a tree inside another workspace', () => {
    const workspace = mkdtempSync(join(tmpdir(), 'canary-4x-workspace-'))
    writeFileSync(join(workspace, 'pnpm-workspace.yaml'), 'packages: []\n')
    const dir = join(workspace, 'nested', '4x')
    expect(enclosingWorkspace(dir)).toBe(workspace)
    expect(() => canary({ dir, fourXRef: '4.x', log: () => {} })).toThrow(/inside the workspace/)
    expect(existsSync(dir)).toBe(false)
  })

  it('finds no workspace above a tree outside one', () => {
    const dir = mkdtempSync(join(tmpdir(), 'canary-4x-test-'))
    writeFileSync(join(dir, 'pnpm-workspace.yaml'), 'packages: []\n')
    expect(enclosingWorkspace(dir)).toBeUndefined()
  })
})
