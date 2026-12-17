import { execFileSync } from 'node:child_process'
import { existsSync, mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { run } from './proc.ts'

const repoRoot = fileURLToPath(new URL('../..', import.meta.url))

export interface Target {
  id: 'baseline' | 'head'
  /** `head`, `ref:<git-ref>` or an npm version, tag or alias for `nuxt`. */
  spec: string
  /** Short commit hash or resolved `nuxt` version. */
  version: string
  /** Install directory, holding `node_modules` and one subdirectory per fixture. */
  dir: string
  /** Packed tarballs, keyed by package name. Empty for registry specs. */
  tarballs: Record<string, string>
  /** pnpm `overrides` pinning the packages `nuxt` depends on to the target's versions. */
  overrides: Record<string, string>
  /** The dependencies of a project installing the target. */
  dependencies: Record<string, string>
  bin: string
}

interface PrepareTargetOptions {
  workdir: string
  log: (message: string) => void
}

export async function prepareTarget (id: Target['id'], spec: string, options: PrepareTargetOptions): Promise<Target> {
  const dir = join(options.workdir, id)
  const packDir = join(options.workdir, `${id}-packs`)
  rmSync(dir, { recursive: true, force: true })
  rmSync(packDir, { recursive: true, force: true })
  mkdirSync(dir, { recursive: true })

  let version: string
  let tarballs: Record<string, string> = {}
  let linkedOverrides: Record<string, string> = {}
  if (spec === 'head' || spec.startsWith('ref:')) {
    const source = spec === 'head' ? repoRoot : await checkoutRef(spec.slice(4), options)
    linkedOverrides = getLinkedOverrides(source)
    version = git(['rev-parse', '--short', spec === 'head' ? 'HEAD' : spec.slice(4)])
    options.log(`packing ${id} (${version})`)
    tarballs = await packWorkspace(source, packDir)
  } else {
    version = spec
  }

  let overrides = {
    ...linkedOverrides,
    ...Object.fromEntries(Object.entries(tarballs).filter(([name]) => name !== 'nuxt').map(([name, file]) => [name, `file:${file}`])),
  }
  options.log(`installing ${id}`)
  const dependencies: Record<string, string> = { nuxt: tarballs.nuxt ? `file:${tarballs.nuxt}` : spec }
  const manifest = { name: `nuxt-bench-${id}`, private: true, type: 'module' }
  await install(dir, { ...manifest, dependencies, overrides })

  const nuxtManifest = JSON.parse(readFileSync(join(dir, 'node_modules/nuxt/package.json'), 'utf8'))
  // `*` accepts the old `nitro@3.0.0` release, which predates the calendar versions and does not
  // export the server builder: ask for the version the target develops against instead
  const requestedPeerVersion = (name: string) => {
    const range = nuxtManifest.peerDependencies?.[name]
    return range === '*' ? nuxtManifest.devDependencies?.[name] ?? range : range
  }
  if (!tarballs.nuxt) {
    version = nuxtManifest.version
    overrides = Object.fromEntries(['@nuxt/kit', '@nuxt/schema'].flatMap(name => nuxtManifest.dependencies?.[name] ? [[name, nuxtManifest.dependencies[name]]] : []))
  }

  // the fixtures use pages, and the server builder needs a Nitro runtime: pnpm does not install an
  // optional peer, so the project has to ask for the ones this version requires
  const optionalPeers = {
    'nitro': requestedPeerVersion('nitro'),
    'vue-router': requestedPeerVersion('vue-router'),
  }
  const requestedPeers = Object.entries(optionalPeers).filter((entry): entry is [string, string] => Boolean(entry[1]))
  if (requestedPeers.length) {
    Object.assign(dependencies, Object.fromEntries(requestedPeers))
    await install(dir, { ...manifest, dependencies, overrides })
  }

  return { id, spec, version, dir, tarballs, overrides, dependencies, bin: join(dir, 'node_modules/nuxt/bin/nuxt.mjs') }
}

/**
 * The workspace overrides that point to a local build or a preview release, e.g. a `file:` build of `vue-router`, so
 * that the target uses the same version of these packages as its workspace.
 */
function getLinkedOverrides (source: string): Record<string, string> {
  const value = execFileSync('pnpm', ['config', 'get', 'overrides', '--json'], { cwd: source, encoding: 'utf8' }).trim()
  const overrides: Record<string, string> = value && value !== 'undefined' ? JSON.parse(value) : {}
  return Object.fromEntries(Object.entries(overrides).flatMap(([name, spec]) => {
    const local = LOCAL_SPEC_RE.exec(spec)
    if (local) {
      return [[name, `file:${resolve(source, local[1]!)}`]]
    }
    return URL_SPEC_RE.test(spec) ? [[name, spec]] : []
  }))
}

const LOCAL_SPEC_RE = /^(?:file|link):(.+)$/
const URL_SPEC_RE = /^https?:\/\//

/** The release age policy of the repository, so that the installs accept the same packages as the workspace. */
let releaseAgeSettings: Record<string, unknown> | undefined
function getReleaseAgeSettings (): Record<string, unknown> {
  releaseAgeSettings ??= Object.fromEntries(['minimumReleaseAge', 'minimumReleaseAgeExclude'].flatMap((key) => {
    const value = execFileSync('pnpm', ['config', 'get', key, '--json'], { cwd: repoRoot, encoding: 'utf8' }).trim()
    return value && value !== 'undefined' ? [[key, JSON.parse(value)]] : []
  }))
  return releaseAgeSettings
}

async function install (dir: string, { overrides, ...manifest }: Record<string, unknown>): Promise<void> {
  writeFileSync(join(dir, 'package.json'), JSON.stringify(manifest, null, 2))
  // JSON is valid YAML; the file also stops pnpm from using a parent workspace
  writeFileSync(join(dir, 'pnpm-workspace.yaml'), JSON.stringify({
    nodeLinker: 'hoisted',
    dangerouslyAllowAllBuilds: true,
    overrides,
    // the linked overrides resolve dependencies of `nuxt` to a local build or a URL
    ...Object.values(overrides as Record<string, string> ?? {}).some(spec => URL_SPEC_RE.test(spec) || (LOCAL_SPEC_RE.test(spec) && !spec.endsWith('.tgz'))) && { blockExoticSubdeps: false },
    ...getReleaseAgeSettings(),
  }, null, 2))
  await run('pnpm', ['install', '--config.lockfile=false', '--config.verify-deps-before-run=false', '--loglevel=error'], { cwd: dir, timeout: 600_000 })
}

/**
 * Installs a fixture whose `package.json` has `dependencies` as a project of its own, with the target's `nuxt`, so they
 * stay outside the target's install footprint. Resolves with whether there was anything to install.
 */
export async function installFixtureDependencies (target: Target, dir: string): Promise<boolean> {
  const manifest = JSON.parse(readFileSync(join(dir, 'package.json'), 'utf8'))
  if (!manifest.dependencies) {
    return false
  }
  await install(dir, { ...manifest, dependencies: { ...target.dependencies, ...manifest.dependencies }, overrides: target.overrides })
  return true
}

function git (args: string[], cwd = repoRoot): string {
  return execFileSync('git', args, { cwd, encoding: 'utf8' }).trim()
}

async function checkoutRef (ref: string, options: PrepareTargetOptions): Promise<string> {
  const sha = git(['rev-parse', '--verify', `${ref}^{commit}`])
  const source = join(options.workdir, 'src', sha)
  if (existsSync(join(source, '.bench-ready'))) {
    return source
  }
  options.log(`checking out ${ref} (${sha.slice(0, 10)})`)
  rmSync(source, { recursive: true, force: true })
  mkdirSync(source, { recursive: true })
  const archive = join(options.workdir, 'src', `${sha}.tar`)
  git(['archive', '--format=tar', `--output=${archive}`, sha])
  execFileSync('tar', ['-xf', archive, '-C', source])
  rmSync(archive)
  options.log(`installing ${ref} workspace`)
  await run('pnpm', ['install', '--frozen-lockfile', '--ignore-scripts', '--config.verify-deps-before-run=false'], { cwd: source, timeout: 900_000, env: { CI: '1' } })
  writeFileSync(join(source, '.bench-ready'), '')
  return source
}

/** Packs `nuxt` and every workspace package it depends on, directly or transitively. */
async function packWorkspace (source: string, destination: string): Promise<Record<string, string>> {
  const packages = new Map<string, { dir: string, version: string, dependencies: string[] }>()
  for (const entry of readdirSync(join(source, 'packages'))) {
    const manifest = join(source, 'packages', entry, 'package.json')
    if (!existsSync(manifest)) {
      continue
    }
    const pkg = JSON.parse(readFileSync(manifest, 'utf8'))
    if (!pkg.private) {
      packages.set(pkg.name, { dir: join(source, 'packages', entry), version: pkg.version, dependencies: Object.keys(pkg.dependencies ?? {}) })
    }
  }

  const queue = ['nuxt']
  const needed = new Set<string>()
  while (queue.length) {
    const name = queue.shift()!
    if (needed.has(name) || !packages.has(name)) {
      continue
    }
    needed.add(name)
    queue.push(...packages.get(name)!.dependencies)
  }

  mkdirSync(destination, { recursive: true })
  const tarballs: Record<string, string> = {}
  for (const name of needed) {
    const pkg = packages.get(name)!
    await run('pnpm', ['--config.verify-deps-before-run=false', 'pack', '--pack-destination', destination], { cwd: pkg.dir, timeout: 600_000 })
    tarballs[name] = resolve(destination, `${name.replace(/^@/, '').replace('/', '-')}-${pkg.version}.tgz`)
    if (!existsSync(tarballs[name])) {
      throw new Error(`expected \`pnpm pack\` to write ${tarballs[name]}`)
    }
  }
  return tarballs
}

export function clearBuildCache (dir: string, { output = true } = {}): void {
  for (const path of ['.nuxt', 'node_modules/.cache', ...output ? ['.output', '.data'] : []]) {
    rmSync(join(dir, path), { recursive: true, force: true })
  }
}
