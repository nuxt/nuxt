/**
 * Mirror `main`'s nitro v3 server builder, nitro compat and kit source into a `4.x` tree with `4.x`'s
 * own `scripts/sync-nitro-v3-server.ts`, then typecheck and test the synced tree.
 * `.github/workflows/canary-4x-sync.yml` runs this on a schedule, so a change on `main` that will
 * break `4.x` at its next sync fails a job there rather than waiting to be found by hand.
 *
 * The tree at `<dir>` is used as it is. This script turns it into a git repository when it is not
 * one, and commits it, because the sync script reads `main`'s commits out of that repository and
 * the unit suite reads `HEAD`. Pass `--4x-ref` with a missing or empty `<dir>` and this script
 * exports it from that ref instead. `<dir>` must not sit inside another workspace, such as the `main`
 * checkout: the 4.x suites take the outermost workspace root above them as the repository root.
 *
 * `main`'s commits are fetched into that repository, two commits deep, from `--from` (default: the
 * `origin` of the checkout this script runs in): the commit to sync and, when the sync runs, the ones
 * `4.x` holds back in `.main-deferred`.
 *
 * Usage:
 *   node scripts/canary-4x-sync.ts <dir> [--main-ref <ref>] [--4x-ref <ref>] [--from <url-or-path>]
 *                                       [--checks sync,typecheck,runtime]
 */
import process from 'node:process'
import { execFileSync, spawnSync } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, realpathSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { delimiter, dirname, isAbsolute, join, resolve } from 'node:path'

export type Check = 'sync' | 'typecheck' | 'runtime'

export const ALL_CHECKS: readonly Check[] = ['sync', 'typecheck', 'runtime']

/** The vitest projects a 4.x tree has whether or not W18 has landed: the unit suites, the four nitro v3 fixture legs, and nitro v2 on the default server builder. */
const PROJECTS = [
  'unit',
  'unit-nitro-v3',
  'fixtures:nitro3-*',
  'fixtures:vite-dev-default-manifest-on-json',
  'fixtures:vite-built-default-manifest-on-json',
]

/** The fixture legs building on `server.builder: '@nuxt/nitropack-server'`, which only a matrix that names that package has. */
const NITROPACK_SERVER_PROJECT = 'fixtures:*nitropack-server'
const NITROPACK_SERVER_PACKAGE = '@nuxt/nitropack-server'

const REPO_ROOT = resolve(import.meta.dirname, '..')

/** The files `findWorkspaceDir` from `pkg-types` treats as marking a workspace root. */
const WORKSPACE_FILES = ['pnpm-workspace.yaml', 'lerna.json', 'turbo.json', 'rush.json', 'deno.json', 'deno.jsonc']

export interface CanaryOptions {
  dir: string
  mainRef?: string
  fourXRef?: string
  from?: string
  checks?: readonly Check[]
  log?: (message: string) => void
}

export function parseChecks (value: string): Check[] {
  const requested = value.split(',').map(name => name.trim()).filter(Boolean)
  const unknown = requested.filter(name => !ALL_CHECKS.includes(name as Check))
  if (unknown.length) {
    throw new Error(`Unknown check(s) ${unknown.join(', ')}; \`--checks\` takes a comma-separated list of ${ALL_CHECKS.join(', ')}.`)
  }
  if (!requested.length) {
    throw new Error(`\`--checks\` needs at least one of ${ALL_CHECKS.join(', ')}.`)
  }
  return ALL_CHECKS.filter(check => requested.includes(check))
}

export function parseArgs (argv: readonly string[]): CanaryOptions {
  const options: Partial<CanaryOptions> = {}
  const positional: string[] = []
  for (let index = 0; index < argv.length; index++) {
    const argument = argv[index]!
    const [name, inline] = argument.split(/=(.*)/s) as [string, string | undefined]
    const value = () => {
      if (inline !== undefined) { return inline }
      const next = argv[++index]
      if (next === undefined) { throw new Error(`\`${name}\` needs a value.`) }
      return next
    }
    switch (name) {
      case '--main-ref': options.mainRef = value(); break
      case '--4x-ref': options.fourXRef = value(); break
      case '--from': options.from = value(); break
      case '--checks': options.checks = parseChecks(value()); break
      default:
        if (name.startsWith('--')) { throw new Error(`Unknown option \`${name}\`.`) }
        positional.push(argument)
    }
  }
  if (positional.length !== 1) {
    throw new Error('Pass one directory holding the 4.x tree.')
  }
  const dir = positional[0]!
  return { ...options, dir: isAbsolute(dir) ? dir : resolve(dir) }
}

/** The vitest projects to run against the synced tree, given 4.x's own `vitest.config.ts`. */
export function runtimeProjects (vitestConfig = ''): string[] {
  const projects = [...PROJECTS]
  if (vitestConfig.includes(`'${NITROPACK_SERVER_PACKAGE}'`)) {
    projects.push(NITROPACK_SERVER_PROJECT)
  }
  return projects
}

/** The nearest directory above `dir` holding a workspace file, which the 4.x suites would take as their repository root. */
export function enclosingWorkspace (dir: string): string | undefined {
  for (let current = dirname(resolve(dir)); ; current = dirname(current)) {
    if (WORKSPACE_FILES.some(file => existsSync(join(current, file)))) { return current }
    if (dirname(current) === current) { return }
  }
}

function git (cwd: string, ...args: string[]): string {
  return execFileSync('git', args, { cwd, encoding: 'utf8', maxBuffer: 64 * 1024 * 1024, stdio: ['ignore', 'pipe', 'pipe'] })
}

function run (command: string, args: string[], cwd: string, log: (message: string) => void, env?: NodeJS.ProcessEnv): void {
  log(`\n$ ${[command, ...args].join(' ')}`)
  const { status, error } = spawnSync(command, args, { cwd, env: env ?? process.env, stdio: 'inherit' })
  if (error) { throw error }
  if (status !== 0) { throw new Error(`\`${[command, ...args].join(' ')}\` exited with ${status}.`) }
}

/** The argv of each command in a `typecheck` script, so one failing program cannot hide the next. */
export function typecheckLegs (script: string): string[][] {
  const legs: string[][] = []
  let argv: string[] = []
  let word = ''
  let inWord = false
  let quote: string | undefined
  const endWord = () => {
    if (!inWord) { return }
    argv.push(word)
    word = ''
    inWord = false
  }
  const endLeg = () => {
    endWord()
    if (argv.length) {
      legs.push(argv)
      argv = []
    }
  }
  for (let index = 0; index < script.length; index++) {
    const character = script[index]!
    if (quote) {
      if (character === quote) { quote = undefined } else { word += character }
      continue
    }
    if (character === '"' || character === '\'') {
      quote = character
      inWord = true
      continue
    }
    if (character === '&' && script[index + 1] === '&') {
      endLeg()
      index++
      continue
    }
    if (/\s/.test(character)) {
      endWord()
      continue
    }
    word += character
    inWord = true
  }
  endLeg()
  if (!legs.length) {
    throw new Error(`The 4.x \`typecheck\` script has no command: ${JSON.stringify(script)}`)
  }
  return legs
}

/**
 * Runs each program in the 4.x `typecheck` script separately. Going through the package manager stops
 * at the first failing program, which leaves the errors in the programs after it out of the report.
 */
export function runTypecheckLegs (options: { dir: string, log?: (message: string) => void }): void {
  const log = options.log ?? ((message: string) => process.stdout.write(`${message}\n`))
  const manifest = JSON.parse(readFileSync(join(options.dir, 'package.json'), 'utf8')) as { scripts?: Record<string, string> }
  const script = manifest.scripts?.typecheck
  if (typeof script !== 'string') {
    throw new TypeError(`${options.dir}/package.json has no \`typecheck\` script to run.`)
  }
  const legs = typecheckLegs(script)
  const env = { ...process.env, PATH: [join(options.dir, 'node_modules', '.bin'), process.env.PATH].filter(Boolean).join(delimiter) }
  const failed: string[] = []
  for (const [command, ...args] of legs) {
    try {
      run(command!, args, options.dir, log, env)
    } catch (error) {
      failed.push([command, ...args].join(' '))
      log(`\n✗ typecheck leg: ${error instanceof Error ? error.message : String(error)}`)
    }
  }
  if (failed.length) {
    throw new Error(`${failed.length} of ${legs.length} \`typecheck\` legs failed: ${failed.join(', ')}`)
  }
}

/**
 * A `--from` that is a path is resolved against the invocation directory, because the fetch happens
 * inside the 4.x tree, where a relative path names something else. A default `--from` comes from the
 * checkout's own `origin`, so that one is relative to `base`.
 */
export function resolveSource (from: string, base = process.cwd()): string {
  return isRemoteSource(from) ? from : resolve(base, from)
}

/** Whether `from` names a remote rather than a path: a URL, `user@host:path`, or `host:path`. */
function isRemoteSource (from: string): boolean {
  return /^[a-z][a-z0-9+.-]*:\/\//i.test(from)
    || /^[\w.-]+@[\w.-]+:/.test(from)
    || /^[\w-]+(?:\.[\w-]+)+:/.test(from)
}

function resolveCommit (ref: string): string {
  try {
    return git(REPO_ROOT, 'rev-parse', '--verify', `${ref}^{commit}`).trim()
  } catch {
    git(REPO_ROOT, 'fetch', '--no-tags', '--depth=1', 'origin', ref)
    return git(REPO_ROOT, 'rev-parse', '--verify', 'FETCH_HEAD^{commit}').trim()
  }
}

function exportTree (ref: string, dir: string, log: (message: string) => void): string {
  if (existsSync(dir) && readdirSync(dir).length) {
    throw new Error(`${dir} is not empty. Point \`--4x-ref\` at an empty or missing directory, or drop it to use the tree that is already there.`)
  }
  const commit = resolveCommit(ref)
  const tar = join(mkdtempSync(join(tmpdir(), 'canary-4x-')), 'tree.tar')
  log(`\nExporting ${commit.slice(0, 10)} to ${dir}`)
  try {
    execFileSync('git', ['archive', '--format=tar', `--output=${tar}`, commit], { cwd: REPO_ROOT, stdio: ['ignore', 'pipe', 'inherit'] })
    mkdirSync(dir, { recursive: true })
    execFileSync('tar', ['-xf', tar, '-C', dir], { stdio: ['ignore', 'pipe', 'inherit'] })
  } finally {
    rmSync(tar, { recursive: true, force: true })
  }
  return commit
}

/** The commits `4.x` holds back from the sync, which the sync reverts out of the mirrored files. */
export function deferredCommits (dir: string): string[] {
  const file = join(dir, 'packages', 'nitro-v3-server', '.main-deferred')
  if (!existsSync(file)) { return [] }
  return readFileSync(file, 'utf8')
    .split('\n')
    .map(line => line.replace(/#.*$/, '').trim().split(/\s+/)[0] ?? '')
    .filter(line => /^[0-9a-f]{40}$/.test(line))
}

/** Retries the transient `shallow file has changed since we read it` failure. */
function fetchShallow (dir: string, args: string[]): void {
  for (let attempt = 1; ; attempt++) {
    try {
      git(dir, 'fetch', ...args)
      return
    } catch (error) {
      const stderr = String((error as { stderr?: Buffer }).stderr ?? '')
      if (attempt >= 3 || !/shallow file has changed/.test(stderr)) { throw error }
    }
  }
}

/** The commits to fetch: everything the sync reverts, or just the one the checks read when it is not selected. */
export function fetchCommits (main: string, deferred: readonly string[], checks: readonly Check[]): string[] {
  return checks.includes('sync') ? [main, ...deferred] : [main]
}

/**
 * Gives the 4.x tree the commits the checks read, two deep: the one to sync and, when the sync runs,
 * the ones `.main-deferred` reverts, so it finds each commit and the parent it diffs against.
 */
function prepareRepository (dir: string, from: string, commits: string[], log: (message: string) => void): void {
  if (!existsSync(join(dir, '.git'))) {
    git(dir, 'init', '--quiet')
  }
  const configured = (() => {
    try {
      return git(dir, 'remote', 'get-url', 'origin').trim()
    } catch {
      return ''
    }
  })()
  if (!configured) {
    git(dir, 'remote', 'add', 'origin', from)
  } else if (configured !== from) {
    git(dir, 'remote', 'set-url', 'origin', from)
  }
  log(`\nFetching ${commits.map(commit => commit.slice(0, 10)).join(', ')} from ${from}`)
  fetchShallow(dir, ['--no-tags', '--depth=2', 'origin', ...commits])
}

/** A 4.x checkout has a commit, and the unit suite reads one out of `HEAD` (`scripts/check-diagnostics-drift.test.ts`), so an exported tree needs one too. */
function commitTree (dir: string, message: string, log: (message: string) => void): void {
  try {
    git(dir, 'rev-parse', '--verify', 'HEAD')
    return
  } catch {
    // the repository has no commit yet
  }
  log(`\nCommitting the tree so \`HEAD\` exists: ${message}`)
  git(dir, 'add', '--all')
  execFileSync('git', ['-c', 'commit.gpgsign=false', 'commit', '--quiet', '--no-verify', '--message', message], {
    cwd: dir,
    stdio: ['ignore', 'pipe', 'inherit'],
    env: {
      ...process.env,
      GIT_AUTHOR_NAME: 'nuxt canary',
      GIT_AUTHOR_EMAIL: 'canary@nuxt.invalid',
      GIT_COMMITTER_NAME: 'nuxt canary',
      GIT_COMMITTER_EMAIL: 'canary@nuxt.invalid',
    },
  })
}

export function canary (options: CanaryOptions): void {
  const log = options.log ?? ((message: string) => process.stdout.write(`${message}\n`))
  const checks = options.checks ?? ALL_CHECKS
  const dir = options.dir

  const workspace = enclosingWorkspace(dir)
  if (workspace) {
    throw new Error(`${dir} is inside the workspace at ${workspace}, which the 4.x suites would resolve as their repository root. Put the 4.x tree outside it.`)
  }
  if (options.fourXRef) { exportTree(options.fourXRef, dir, log) }
  if (!existsSync(join(dir, 'package.json'))) {
    throw new Error(`${dir} holds no 4.x tree. Check one out there, or pass \`--4x-ref\`.`)
  }

  const mainRef = options.mainRef ?? 'origin/main'
  const main = resolveCommit(mainRef)
  const from = options.from === undefined
    ? resolveSource(git(REPO_ROOT, 'remote', 'get-url', 'origin').trim(), REPO_ROOT)
    : resolveSource(options.from)
  prepareRepository(dir, from, fetchCommits(main, deferredCommits(dir), checks), log)

  if (checks.includes('sync')) {
    run(process.execPath, [join('scripts', 'sync-nitro-v3-server.ts'), main], dir, log)
  } else {
    log('\nSkipping the sync, so the checks below run against the tree as it is.')
  }
  commitTree(dir, `canary: 4.x tree synced from main ${main.slice(0, 10)}`, log)

  if (!checks.includes('typecheck') && !checks.includes('runtime')) {
    log(`\nmain ${main.slice(0, 10)} synced cleanly into ${dir}.`)
    return
  }

  run('pnpm', ['install', '--frozen-lockfile'], dir, log)

  const failures: Check[] = []
  const attempt = (check: Check, step: () => void) => {
    try {
      step()
    } catch (error) {
      failures.push(check)
      log(`\n✗ ${check}: ${error instanceof Error ? error.message : String(error)}`)
    }
  }

  if (checks.includes('typecheck')) {
    attempt('typecheck', () => runTypecheckLegs({ dir, log }))
  }
  if (checks.includes('runtime')) {
    attempt('runtime', () => run('pnpm', ['exec', 'playwright-core', 'install', 'chromium'], dir, log))
    attempt('runtime', () => run('pnpm', ['test:prepare'], dir, log))
    attempt('runtime', () => run('pnpm', ['exec', 'vitest', 'run', ...runtimeProjects(readFileSync(join(dir, 'vitest.config.ts'), 'utf8')).flatMap(project => ['--project', project])], dir, log))
  }

  if (failures.length) {
    throw new Error(`main ${main.slice(0, 10)} fails the canary: ${[...new Set(failures)].join(', ')}.`)
  }
  log(`\nmain ${main.slice(0, 10)} passes the canary (${checks.join(', ')}).`)
}

if (process.argv[1] && existsSync(process.argv[1]) && realpathSync(process.argv[1]) === realpathSync(import.meta.filename)) {
  canary(parseArgs(process.argv.slice(2)))
}
