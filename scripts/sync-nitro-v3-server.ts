/**
 * Mirror the Nitro v3 server builder, its compatibility layer and the kit source from `main`:
 * `packages/nitro-server` into `packages/nitro-v3-server`, and `packages/nitro-compat` and
 * `packages/kit/src` as is. Each package keeps its own `package.json`. The commit they were
 * taken from is recorded in `packages/nitro-v3-server/.main-ref`.
 *
 * Commits listed in `packages/nitro-v3-server/.main-deferred` (one full sha per line, oldest first,
 * `#` starts a comment) are reverted from the mirrored files, so a change on `main` can be held
 * back from 4.x while the mirror moves past it. Each must be an ancestor of the recorded commit.
 * An entry whose second field is `[fuzz]` reverts with reduced context, for a commit that a later
 * one on `main` has since added lines next to. An entry marked `[moved <from>=<to>]` reverts the
 * commit's hunks for `from` against `to`, for a file a later commit on `main` has moved. It only
 * takes effect once `to` exists at the commit being synced, so an entry stays valid at an earlier
 * pin, e.g. `[moved packages/nitro-server/src/index.ts=packages/nitro-server/src/bundle.ts]`.
 *
 * Usage:
 *   node scripts/sync-nitro-v3-server.ts [ref]          copy from `ref` (default `origin/main`) and record it
 *   node scripts/sync-nitro-v3-server.ts --check        compare with the recorded commit
 *   node scripts/sync-nitro-v3-server.ts <ref> --check  compare with `ref`
 */
import process from 'node:process'
import { execFileSync } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, realpathSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join, relative, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

export interface Mirror {
  source: string
  target: string
  /** Files of the target that are not taken from the source. */
  kept: Set<string>
}

export interface PackageManifest {
  name?: string
  dependencies?: Record<string, string>
  optionalDependencies?: Record<string, string>
  peerDependencies?: Record<string, string>
  devDependencies?: Record<string, string>
}

export interface WorkspacePackage {
  name: string
  dir: string
  manifest: PackageManifest
}

export interface SyncOptions {
  repoRoot?: string
  ref?: string
  check?: boolean
  mirrors?: readonly Mirror[]
  log?: (message: string) => void
}

const BUILDER = 'packages/nitro-v3-server'
const REF_FILE = '.main-ref'
const DEFERRED_FILE = '.main-deferred'
export const MIRRORS: Mirror[] = [
  { source: 'packages/nitro-server', target: BUILDER, kept: new Set(['package.json', REF_FILE, DEFERRED_FILE]) },
  { source: 'packages/kit/src', target: 'packages/kit/src', kept: new Set() },
  { source: 'packages/nitro-compat', target: 'packages/nitro-compat', kept: new Set(['package.json']) },
]
const IGNORED = new Set(['node_modules', 'dist', 'LICENSE', 'README.md'])

function resolveTargetPackageDir (entry: Mirror, sourcePkgDir: string): string {
  const subpath = entry.source.slice(sourcePkgDir.length)
  if (subpath && entry.target.endsWith(subpath)) {
    return entry.target.slice(0, -subpath.length)
  }
  return entry.target
}

export function findPreconditionErrors (
  mirrors: readonly Mirror[],
  sourcePackages: ReadonlyMap<string, WorkspacePackage>,
  targetManifests: ReadonlyMap<string, PackageManifest>,
  refLabel: string,
): string[] {
  const targetByName = new Map<string, string>()
  for (const [dir, manifest] of targetManifests) {
    if (manifest.name) {
      targetByName.set(manifest.name, dir)
    }
  }

  const findSourcePackage = (path: string): WorkspacePackage | undefined => {
    for (const pkg of sourcePackages.values()) {
      if (path === pkg.dir || path.startsWith(`${pkg.dir}/`)) {
        return pkg
      }
    }
  }

  const errors: string[] = []
  const mirroredSourceDirs = new Set<string>()
  const queue: WorkspacePackage[] = []
  const visited = new Set<string>()

  for (const entry of mirrors) {
    const sourcePkg = findSourcePackage(entry.source)
    if (!sourcePkg) {
      errors.push(`Mirror source \`${entry.source}\` has no package manifest at ${refLabel}.`)
      continue
    }
    mirroredSourceDirs.add(sourcePkg.dir)
    const targetPkgDir = resolveTargetPackageDir(entry, sourcePkg.dir)
    if (!targetManifests.has(targetPkgDir)) {
      errors.push(`Mirror target \`${targetPkgDir}\` for \`${sourcePkg.name}\` (\`${entry.source}\`) has no \`${targetPkgDir}/package.json\` manifest. Create \`${targetPkgDir}/package.json\` before syncing.`)
    }
    if (!visited.has(sourcePkg.name)) {
      visited.add(sourcePkg.name)
      queue.push(sourcePkg)
    }
  }

  const reported = new Set<string>()
  while (queue.length) {
    const pkg = queue.shift()!
    const runtimeDeps = [
      ...Object.entries(pkg.manifest.dependencies || {}),
      ...Object.entries(pkg.manifest.optionalDependencies || {}),
    ]
    for (const [depName, spec] of runtimeDeps) {
      const depPkg = sourcePackages.get(depName)
      if (!depPkg && !spec.startsWith('workspace:')) { continue }
      if (!depPkg) {
        if (!targetByName.has(depName) && !reported.has(`missing-source:${depName}`)) {
          reported.add(`missing-source:${depName}`)
          errors.push(`\`${pkg.name}\` (${pkg.dir}) depends on workspace package \`${depName}\` at ${refLabel}, which does not exist in \`packages/\`.`)
        }
        continue
      }
      if (!mirroredSourceDirs.has(depPkg.dir) && !reported.has(`unmirrored:${depName}`)) {
        reported.add(`unmirrored:${depName}`)
        const missing = targetByName.has(depName)
          ? `has no mirror entry in \`MIRRORS\`. Add a mirror entry for \`${depPkg.dir}\` in \`scripts/sync-nitro-v3-server.ts\`.`
          : `has no mirror entry in \`MIRRORS\` and no target \`package.json\` manifest. Add a mirror entry for \`${depPkg.dir}\` in \`scripts/sync-nitro-v3-server.ts\` and create its target \`package.json\`.`
        errors.push(`\`${pkg.name}\` (${pkg.dir}) depends on \`${depName}\` (${depPkg.dir}) at ${refLabel}, which ${missing}`)
      }
      if (!visited.has(depPkg.name)) {
        visited.add(depPkg.name)
        queue.push(depPkg)
      }
    }

    const otherDeps = [
      ...Object.entries(pkg.manifest.peerDependencies || {}),
      ...Object.entries(pkg.manifest.devDependencies || {}),
    ]
    for (const [depName, spec] of otherDeps) {
      if (!spec.startsWith('workspace:')) { continue }
      const depPkg = sourcePackages.get(depName)
      if (targetByName.has(depName) || (depPkg && mirroredSourceDirs.has(depPkg.dir))) { continue }
      if (!reported.has(`missing-target:${depName}`) && !reported.has(`unmirrored:${depName}`)) {
        reported.add(`missing-target:${depName}`)
        const location = depPkg ? ` (${depPkg.dir})` : ''
        const action = depPkg
          ? `Add a mirror entry for \`${depPkg.dir}\` in \`scripts/sync-nitro-v3-server.ts\` and create its target \`package.json\`.`
          : `Create its target \`package.json\` in \`packages/\`.`
        errors.push(`\`${pkg.name}\` (${pkg.dir}) has a workspace dependency on \`${depName}\`${location} at ${refLabel}, which has no target \`package.json\` manifest. ${action}`)
      }
    }
  }

  return errors
}

function readSourcePackages (
  git: (...command: string[]) => Buffer,
  commit: string,
  reverted: ReadonlyMap<string, Buffer | null>,
): Map<string, WorkspacePackage> {
  const packages = new Map<string, WorkspacePackage>()
  const dirs = git('ls-tree', '-d', '--name-only', commit, 'packages/').toString().split('\n').filter(Boolean)
  for (const dir of dirs) {
    let raw: Buffer | null | undefined = reverted.get(`${dir}/package.json`)
    if (raw === undefined) {
      try {
        raw = git('show', `${commit}:${dir}/package.json`)
      } catch {
        continue
      }
    }
    if (!raw) { continue }
    const manifest = JSON.parse(raw.toString()) as PackageManifest
    if (manifest.name) {
      packages.set(manifest.name, { name: manifest.name, dir, manifest })
    }
  }
  return packages
}

function readTargetManifests (repoRoot: string, mirrors: readonly Mirror[]): Map<string, PackageManifest> {
  const manifests = new Map<string, PackageManifest>()
  const packagesDir = resolve(repoRoot, 'packages')
  if (existsSync(packagesDir)) {
    for (const entry of readdirSync(packagesDir, { withFileTypes: true })) {
      if (!entry.isDirectory()) { continue }
      const dir = `packages/${entry.name}`
      const manifestPath = resolve(repoRoot, dir, 'package.json')
      if (existsSync(manifestPath)) {
        manifests.set(dir, JSON.parse(readFileSync(manifestPath, 'utf8')))
      }
    }
  }
  for (const entry of mirrors) {
    const manifestPath = resolve(repoRoot, entry.target, 'package.json')
    if (!manifests.has(entry.target) && existsSync(manifestPath)) {
      manifests.set(entry.target, JSON.parse(readFileSync(manifestPath, 'utf8')))
    }
  }
  return manifests
}

function listFiles (dir: string, root = dir): string[] {
  return readdirSync(dir).flatMap((name) => {
    if (IGNORED.has(name)) { return [] }
    const path = join(dir, name)
    return statSync(path).isDirectory() ? listFiles(path, root) : [relative(root, path).replace(/\\/g, '/')]
  })
}

/** Rewrites a deferred commit's patch file headers for paths a later commit on `main` has moved. */
function remapPatchPaths (patch: string, moved: ReadonlyMap<string, string>): string {
  if (!moved.size) { return patch }
  const remapHeader = (header: string, prefix: string) => {
    const target = moved.get(header.slice(prefix.length))
    return target ? `${prefix}${target}` : header
  }
  return patch.split('\n').map((line) => {
    if (line.startsWith('--- a/')) { return remapHeader(line, '--- a/') }
    if (line.startsWith('+++ b/')) { return remapHeader(line, '+++ b/') }
    if (line.startsWith('diff --git a/')) {
      const separator = line.lastIndexOf(' b/')
      if (separator === -1) { return line }
      return `${remapHeader(line.slice(0, separator), 'diff --git a/')} ${remapHeader(line.slice(separator + 1), 'b/')}`
    }
    return line
  }).join('\n')
}

export function syncNitroV3Server (options: SyncOptions = {}): { commit: string, drift: number } {
  const repoRoot = options.repoRoot ?? resolve(import.meta.dirname, '..')
  const mirrors = options.mirrors ?? MIRRORS
  const check = options.check ?? false
  const requested = options.ref
  const log = options.log ?? ((message: string) => process.stdout.write(`${message}\n`))
  const refFile = resolve(repoRoot, BUILDER, REF_FILE)
  const git = (...command: string[]) => execFileSync('git', command, { cwd: repoRoot, maxBuffer: 64 * 1024 * 1024, stdio: ['ignore', 'pipe', 'pipe'] })

  function ensureCommit (sha: string, depth: number) {
    try {
      git('cat-file', '-e', `${sha}~${depth - 1}^{commit}`)
    } catch {
      git('fetch', `--depth=${depth}`, 'origin', sha)
    }
  }

  function resolveRef (): string {
    if (requested) { return requested }
    if (!check) { return 'origin/main' }
    if (!existsSync(refFile)) {
      throw new Error(`No commit is recorded in ${BUILDER}/${REF_FILE}. Run this script without \`--check\` first.`)
    }
    const recorded = readFileSync(refFile, 'utf8').trim()
    ensureCommit(recorded, 1)
    return recorded
  }

  function readDeferred (): { sha: string, fuzz: boolean, moved: Map<string, string> }[] {
    const file = resolve(repoRoot, BUILDER, DEFERRED_FILE)
    if (!existsSync(file)) { return [] }
    const entries = readFileSync(file, 'utf8').split('\n').map((line) => {
      const text = line.replace(/#.*$/, '').trim()
      const fields = text.split(/\s+/).filter(Boolean)
      const moved = new Map<string, string>()
      for (const marker of text.matchAll(/\[moved ([^\]]+)\]/g)) {
        for (const pair of marker[1]!.split(/\s+/).filter(Boolean)) {
          const [from, to] = pair.split('=')
          if (!from || !to) {
            throw new Error(`${BUILDER}/${DEFERRED_FILE} has a malformed \`[moved]\` marker: ${marker[0]}`)
          }
          moved.set(from, to)
        }
      }
      return { sha: fields[0]!, fuzz: fields.includes('[fuzz]'), moved }
    }).filter(entry => entry.sha)
    const abbreviated = entries.map(entry => entry.sha).filter(sha => !/^[0-9a-f]{40}$/.test(sha))
    if (abbreviated.length) {
      throw new Error(`${BUILDER}/${DEFERRED_FILE} must list full commit shas, so they can be fetched in a shallow clone: ${abbreviated.join(', ')}`)
    }
    return entries
  }

  /** The mirrored files the deferred commits touch, as they are at `ref` with those commits reverted (`null` when reverting removes the file). */
  function revertDeferred (ref: string): Map<string, Buffer | null> {
    const reverted = new Map<string, Buffer | null>()
    const deferred = readDeferred()
    if (!deferred.length) { return reverted }

    const pkgDirs = git('ls-tree', '-d', '--name-only', ref, 'packages/').toString().split('\n').filter(Boolean)
    const sources = [...new Set(mirrors.flatMap((entry) => {
      const pkgDir = pkgDirs.find(dir => entry.source === dir || entry.source.startsWith(`${dir}/`))
      return pkgDir && pkgDir !== entry.source ? [entry.source, `${pkgDir}/package.json`] : [entry.source]
    }))]
    const dir = mkdtempSync(join(tmpdir(), 'nitro-v3-deferred-'))
    try {
      const filesAtRef = new Set(git('ls-tree', '-r', '--name-only', ref, '--', ...sources).toString().split('\n').filter(Boolean))
      const patches = deferred.map(({ sha, fuzz, moved }) => {
        ensureCommit(sha, 2)
        const changed = git('diff', '--name-only', '--no-renames', `${sha}^`, sha, '--', ...sources).toString().split('\n').filter(Boolean)
        const current = new Map<string, string>()
        for (const [from, to] of moved) {
          if (!changed.includes(from)) {
            throw new Error(`${BUILDER}/${DEFERRED_FILE} moves \`${from}\` for ${sha.slice(0, 10)}, which does not change that file.`)
          }
          // `main` has not made the move at this commit yet
          if (filesAtRef.has(to)) {
            current.set(from, to)
          }
        }
        const paths = changed.map(path => current.get(path) ?? path)
        const patch = remapPatchPaths(git('diff', '--binary', '--no-renames', `${sha}^`, sha, '--', ...sources).toString(), current)
        return { sha, fuzz, paths, patch }
      })
      const paths = new Set(patches.flatMap(entry => entry.paths))
      for (const path of paths) {
        try {
          const contents = git('show', `${ref}:${path}`)
          mkdirSync(dirname(join(dir, path)), { recursive: true })
          writeFileSync(join(dir, path), contents)
        } catch {
          // added by a deferred commit and removed again since; reverting the patch reports it
        }
      }
      for (const { sha, fuzz, paths, patch } of patches.reverse()) {
        if (!paths.length) { continue }
        try {
          execFileSync('git', ['apply', '--reverse', ...fuzz ? ['-C1'] : [], '--binary', '-'], { cwd: dir, input: patch, stdio: ['pipe', 'pipe', 'pipe'] })
        } catch (error) {
          throw new Error(`${sha.slice(0, 10)} in ${BUILDER}/${DEFERRED_FILE} no longer reverts cleanly at ${ref}. Backport it, move it after the commits that build on it, or mark it [fuzz].\n${(error as { stderr?: Buffer }).stderr?.toString() ?? error}`, { cause: error })
        }
        log(`Deferred ${git('log', '-1', '--format=%h %s', sha).toString().trim()}`)
      }
      for (const path of paths) {
        reverted.set(path, existsSync(join(dir, path)) ? readFileSync(join(dir, path)) : null)
      }
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
    return reverted
  }

  function mirror ({ source, target, kept }: Mirror, ref: string, reverted: Map<string, Buffer | null>): { changed: string[], removed: string[] } {
    const files = new Set(git('ls-tree', '-r', '--name-only', ref, source).toString().split('\n').filter(Boolean))
    for (const [path, contents] of reverted) {
      if (!path.startsWith(`${source}/`)) { continue }
      if (contents) { files.add(path) } else { files.delete(path) }
    }
    const sourceFiles = [...files]
      .map(path => path.slice(source.length + 1))
      .filter(path => !kept.has(path))

    const changed: string[] = []
    for (const path of sourceFiles) {
      const contents = reverted.get(`${source}/${path}`) ?? git('show', `${ref}:${source}/${path}`)
      const file = resolve(repoRoot, target, path)
      if (existsSync(file) && readFileSync(file).equals(contents)) { continue }
      changed.push(path)
      if (!check) {
        mkdirSync(dirname(file), { recursive: true })
        writeFileSync(file, contents)
      }
    }

    const expected = new Set(sourceFiles)
    const removed = listFiles(resolve(repoRoot, target)).filter(path => !kept.has(path) && !expected.has(path))
    if (!check) {
      for (const path of removed) {
        rmSync(resolve(repoRoot, target, path))
      }
    }
    return { changed, removed }
  }

  const ref = resolveRef()
  const commit = git('rev-parse', ref).toString().trim()
  const reverted = revertDeferred(commit)

  const sourcePackages = readSourcePackages(git, commit, reverted)
  const targetManifests = readTargetManifests(repoRoot, mirrors)
  const errors = findPreconditionErrors(mirrors, sourcePackages, targetManifests, commit.slice(0, 10))
  if (errors.length) {
    throw new Error(`Cannot sync from ${commit.slice(0, 10)}:\n${errors.map(error => `  - ${error}`).join('\n')}`)
  }

  let drift = 0
  for (const entry of mirrors) {
    const { changed, removed } = mirror(entry, ref, reverted)
    drift += changed.length + removed.length
    log(`${check ? 'Compared with' : 'Synced from'} ${entry.source} at ${commit.slice(0, 10)}: ${changed.length} changed, ${removed.length} removed.`)
    for (const path of changed) { log(`  changed  ${path}`) }
    for (const path of removed) { log(`  removed  ${path}`) }
  }

  const sourcePackagePath = `${mirrors[0]!.source}/package.json`
  const sourcePackage = JSON.parse((reverted.get(sourcePackagePath) ?? git('show', `${ref}:${sourcePackagePath}`)).toString())
  const targetPackage = JSON.parse(readFileSync(resolve(repoRoot, BUILDER, 'package.json'), 'utf8'))
  const names = (pkg: Record<string, Record<string, string> | undefined>) => new Set(['dependencies', 'peerDependencies', 'devDependencies'].flatMap(field => Object.keys(pkg[field] || {})))
  const sourceNames = names(sourcePackage)
  const targetNames = names(targetPackage)
  const missing = [...sourceNames].filter(name => !targetNames.has(name))
  const extra = [...targetNames].filter(name => !sourceNames.has(name))
  if (missing.length || extra.length) {
    log(`Dependencies differ in ${BUILDER}/package.json:`)
    for (const name of missing) { log(`  missing  ${name}`) }
    for (const name of extra) { log(`  extra    ${name}`) }
  }

  if (!check) {
    writeFileSync(refFile, `${commit}\n`)
  }
  return { commit, drift }
}

if (process.argv[1] && existsSync(process.argv[1]) && realpathSync(process.argv[1]) === realpathSync(fileURLToPath(import.meta.url))) {
  const args = process.argv.slice(2)
  const check = args.includes('--check')
  const requested = args.find(arg => !arg.startsWith('--'))
  const { drift } = syncNitroV3Server({ ref: requested, check })
  if (check && drift) {
    process.exitCode = 1
  }
}
