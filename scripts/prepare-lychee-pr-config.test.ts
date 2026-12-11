import { execFileSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, readFileSync, renameSync, rmSync, unlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import process from 'node:process'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'

import { docsFileToUrlPath, generatePrLycheeConfig, urlPathToRemapRule } from './prepare-lychee-pr-config.mjs'

describe('docsFileToUrlPath', () => {
  it('maps numbered and unnumbered markdown pages to nuxt.com docs paths', () => {
    expect(docsFileToUrlPath('docs/4.api/4.server/8.fetch.md')).toBe('api/server/fetch')
    expect(docsFileToUrlPath('docs/2.directory-structure/1.server/1.api.md')).toBe('directory-structure/server/api')
    expect(docsFileToUrlPath('docs/4.api/3.utils/$fetch.md')).toBe('api/utils/$fetch')
    expect(docsFileToUrlPath('docs/errors/e8014.md')).toBe('errors/e8014')
    expect(docsFileToUrlPath('docs/2.directory-structure/0.nuxt.md')).toBe('directory-structure/nuxt')
  })

  it('maps index pages to their directory path', () => {
    expect(docsFileToUrlPath('docs/3.guide/7.nitro/index.md')).toBe('guide/nitro')
    expect(docsFileToUrlPath('docs/3.guide/0.index.md')).toBe('guide')
    expect(docsFileToUrlPath('docs/index.md')).toBe('')
  })

  it('skips non-page files, dotfiles, commands docs and traversal segments', () => {
    expect(docsFileToUrlPath('docs/3.guide/7.nitro/.navigation.yml')).toBeNull()
    expect(docsFileToUrlPath('docs/README.md')).toBeNull()
    expect(docsFileToUrlPath('docs/4.api/4.commands/README.md')).toBeNull()
    expect(docsFileToUrlPath('docs/4.api/4.commands/1.dev.md')).toBeNull()
    expect(docsFileToUrlPath('docs/3.guide/.hidden.md')).toBeNull()
    expect(docsFileToUrlPath('docs/3.guide/2...md')).toBeNull()
    expect(docsFileToUrlPath('packages/nuxt/README.md')).toBeNull()
  })
})

describe('urlPathToRemapRule', () => {
  it('matches unversioned and matching-version URLs with optional slash, query or fragment', () => {
    const [pattern, target] = urlPathToRemapRule('api/utils/$fetch', '5.x').split(' ')
    expect(target).toBe('https://pr-added.invalid/')
    const re = new RegExp(pattern!)

    expect(re.test('https://nuxt.com/docs/api/utils/$fetch')).toBe(true)
    expect(re.test('https://nuxt.com/docs/api/utils/$fetch/')).toBe(true)
    expect(re.test('https://nuxt.com/docs/api/utils/$fetch#options')).toBe(true)
    expect(re.test('https://nuxt.com/docs/api/utils/$fetch?tab=1#options')).toBe(true)
    expect(re.test('https://nuxt.com/docs/5.x/api/utils/$fetch')).toBe(true)
    expect(re.test('https://nuxt.com/docs/5.x/api/utils/$fetch#options')).toBe(true)

    expect(re.test('https://nuxt.com/docs/4.x/api/utils/$fetch')).toBe(false)
    expect(re.test('https://nuxt.com/docs/api/utils/$fetch-extra')).toBe(false)
    expect(re.test('https://nuxt.com/docs/api/utils/$fetch/sub')).toBe(false)
  })

  it('rejects malformed docs versions', () => {
    expect(() => urlPathToRemapRule('guide/nitro', '5.x; rm -rf /')).toThrow(/Invalid docs version/)
  })
})

describe('generatePrLycheeConfig', () => {
  it('places PR page remaps before the version remap', () => {
    const config = generatePrLycheeConfig({
      files: [
        'docs/3.guide/7.nitro/.navigation.yml',
        'docs/3.guide/7.nitro/index.md',
        'docs/4.api/4.server/8.fetch.md',
        'docs/4.api/3.utils/$fetch.md',
      ],
      version: '5.x',
    })

    expect(config).toBe([
      'remap = [',
      '  "^https://nuxt\\\\.com/docs/(?:5\\\\.x/)?api/server/fetch/?(?:[?#].*)?$ https://pr-added.invalid/",',
      '  "^https://nuxt\\\\.com/docs/(?:5\\\\.x/)?api/utils/\\\\$fetch/?(?:[?#].*)?$ https://pr-added.invalid/",',
      '  "^https://nuxt\\\\.com/docs/(?:5\\\\.x/)?guide/nitro/?(?:[?#].*)?$ https://pr-added.invalid/",',
      '  "^https://nuxt\\\\.com/docs/([^0-9].*)$ https://nuxt.com/docs/5.x/$1",',
      ']',
      '',
    ].join('\n'))
  })

  it('emits only the version remap when no docs pages are added', () => {
    const config = generatePrLycheeConfig({
      files: ['docs/README.md', 'docs/3.guide/.navigation.yml'],
      version: '4.x',
    })

    expect(config).toBe([
      'remap = [',
      '  "^https://nuxt\\\\.com/docs/([^0-9].*)$ https://nuxt.com/docs/4.x/$1",',
      ']',
      '',
    ].join('\n'))
  })

  it('reads added and renamed docs from git and ignores edits, deletions and shell metacharacters', () => {
    const dir = mkdtempSync(join(tmpdir(), 'pr-lychee-git-'))
    const gitEnv = {
      ...process.env,
      GIT_AUTHOR_NAME: 'Test',
      GIT_AUTHOR_EMAIL: 'test@example.invalid',
      GIT_COMMITTER_NAME: 'Test',
      GIT_COMMITTER_EMAIL: 'test@example.invalid',
      GIT_CONFIG_GLOBAL: join(dir, 'empty.gitconfig'),
      GIT_CONFIG_NOSYSTEM: '1',
    }
    const git = (...args: string[]) => execFileSync('git', args, { cwd: dir, env: gitEnv, encoding: 'utf8' })
    const unusual = 'docs/1.guide/new$(touch INJECTED).md'
    try {
      writeFileSync(join(dir, 'empty.gitconfig'), '')
      git('init', '-q', '-b', 'main')
      mkdirSync(join(dir, 'docs/1.guide'), { recursive: true })
      for (const name of ['old', 'modified', 'deleted']) {
        writeFileSync(join(dir, `docs/1.guide/${name}.md`), `# ${name}\n`)
      }
      git('add', '.')
      git('commit', '-m', 'base')

      renameSync(join(dir, 'docs/1.guide/old.md'), join(dir, 'docs/1.guide/renamed.md'))
      writeFileSync(join(dir, 'docs/1.guide/modified.md'), '# Changed\n')
      unlinkSync(join(dir, 'docs/1.guide/deleted.md'))
      writeFileSync(join(dir, unusual), '# Added\n')
      git('add', '-A')
      git('commit', '-m', 'pr changes')

      const output = join(dir, 'lychee-pr.toml')
      const { BASE_REF: _base, HEAD_REF: _head, ...restEnv } = process.env
      execFileSync(
        process.execPath,
        [fileURLToPath(new URL('./prepare-lychee-pr-config.mjs', import.meta.url))],
        { cwd: dir, env: { ...restEnv, DOCS_VERSION: '5.x', LYCHEE_PR_CONFIG: output } },
      )

      expect(readFileSync(output, 'utf8')).toBe(generatePrLycheeConfig({
        files: ['docs/1.guide/renamed.md', unusual],
        version: '5.x',
      }))
      expect(() => readFileSync(join(dir, 'INJECTED'))).toThrow()
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })
})
