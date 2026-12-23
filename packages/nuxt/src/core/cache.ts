import { createHash, randomBytes } from 'node:crypto'
import { chmod, mkdir, open, readFile, readdir, readlink, realpath, rename, rm, stat, unlink, utimes, writeFile } from 'node:fs/promises'
import type { FileHandle } from 'node:fs/promises'
import { existsSync } from 'node:fs'
import process from 'node:process'
import { Buffer } from 'node:buffer'
import { createIsIgnored, directoryToURL, getLayerDirectories, resolveIgnorePatterns, setBuildOutput, tryUseNitro } from '@nuxt/kit'
import { addBuildInputs, buildDiagnostics, getBuildCacheDir, getDependencyHash, hashBuildValue, isInsideNodeModules, isWithinDir, resolveBuildId, resolveBuildTimestamp, resolveCspRendererConfig, restoreClientBuildState, saveClientBuildState, useServerBuild } from '@nuxt/kit/internal'
import type { Nuxt, NuxtBuildOutputs, NuxtConfigLayer } from '@nuxt/schema'
import { serialize } from 'ohash'
import { glob } from 'tinyglobby'
import { consola } from 'consola'
import { dirname, join, normalize, relative, resolve } from 'pathe'
import { joinURL } from 'ufo'
import { packTar, unpackTar } from 'modern-tar'
import type { BuildEnvironment, Plugin as VitePlugin } from 'vite'

import { generateApp } from './app.ts'

const VUE_ENVIRONMENTS = ['client', 'ssr']

const CACHE_FORMAT_VERSION = 5
const BUILD_OUTPUTS_FILE = 'build-outputs.json'
const BUILD_DIR_PATTERNS = ['**/*', '!analyze/**', '!app-secret']

/**
 * A cache entry is a manifest, `<key>.json`, beside the archives it names. Archives are written
 * under a name of their own before the manifest that names them, so that a build reading the
 * cache while another writes to it sees one complete entry or the other.
 */
interface CacheManifest {
  version: string
  /** Hash of each file the build read that the cache key does not cover, by path relative to `rootDir`. */
  files: Record<string, string>
  archive: string
}

interface CachedEntryChunk {
  type: 'chunk'
  isEntry: true
  fileName: string
  facadeModuleId?: string | null
}

interface ServerCacheManifest extends CacheManifest {
  entries?: CachedEntryChunk[]
}

interface VueCacheManifest extends CacheManifest {
  buildId: string
  timestamp: number
  /** Hash of the generated templates the build was bundled with. */
  templates: string
  /** Hash of the URL paths of non-layer `nitro.publicAssets` files outside `buildDir`. */
  publicAssets: string
  /** Hash of the options once modules have run. */
  options: string
  /** Hash of the resolved Vite config of the client environment, when a cache hit still resolves it. */
  clientConfig?: string
  /** Archive of the client build output and file holding its in-memory state, when it is written outside `buildDir`. */
  client?: { archive: string, state: string }
  /** Whether the build replaced an id it had restored, so what modules derived from that id may be stale. */
  replacedBuildId?: boolean
}

export async function getVueHash (nuxt: Nuxt) {
  const key = await getVueBuildKey(nuxt)
  const hash = key.hash

  const cacheDir = getBuildCacheDir(nuxt)
  const vueDir = join(cacheDir, 'vue')
  const serverDir = join(cacheDir, 'server')
  const manifestFile = join(vueDir, hash + '.json')

  // When the server build runs as a Vite environment the client bundle is written to
  // `output.publicDir`, outside `buildDir`, so it needs its own cache entry.
  const cachesClientAssets = !useServerBuild(nuxt).buildsSeparately
  const csp = await getCspBuildInputs(nuxt)
  let templates = hashTemplates(nuxt, csp)
  const options = hashModuleOptions(nuxt)
  let replacedBuildId: string | undefined
  let resolvedClientConfig: BuildEnvironment['config'] | undefined
  let manifest: VueCacheManifest | undefined
  let clientBuild: Promise<unknown> | undefined
  let clientTar: Promise<Uint8Array | undefined> | undefined
  const waitForClientSnapshot = () => clientBuild?.then(() => clientTar, () => {})
  let clientConfig: string | undefined
  let clientRebuilt = false
  let clientState: Record<string, unknown> | undefined
  let clientEntries: TarEntries | undefined
  let buildDirEntries: TarEntries | undefined
  let buildDirStats: Map<string, string | undefined> | undefined
  let serverCache: { key: string, environment: string } | undefined
  let serverRestored = false
  let serverArchive: Promise<Uint8Array | undefined> | undefined
  let serverEntryChunks: CachedEntryChunk[] | undefined
  let ssrRebuilt = false

  async function writeBuildDirArchive () {
    await persistBuildOutputs(nuxt)
    const archive = `${hash}.${randomBytes(6).toString('base64url')}.tar`
    await writeFileAtomic(join(vueDir, archive), await packDir(nuxt.options.buildDir, BUILD_DIR_PATTERNS, false))
    return archive
  }

  async function restoreCachedBuild () {
    const start = Date.now()
    manifest = await readValidManifest<VueCacheManifest>(nuxt, manifestFile)
    if (!manifest || manifest.templates !== templates || manifest.options !== options || manifest.publicAssets !== await hashExtraPublicAssets(nuxt)) {
      return false
    }
    if (cachesClientAssets) {
      if (!manifest.client) {
        return false
      }
      clientState = await readJson(join(vueDir, manifest.client.state))
      // read up front, as the client build is skipped before its files are restored
      clientEntries = clientState && await readTar(join(vueDir, manifest.client.archive))
      if (!clientEntries) {
        return false
      }
    }
    buildDirEntries = await readTar(join(vueDir, manifest.archive))
    if (!buildDirEntries) {
      return false
    }
    if (cachesClientAssets) {
      // nothing is restored until the resolved Vite config is known to match, and files written
      // before then, such as in `build:before`, take precedence over the cached ones
      buildDirStats = await statEntries(nuxt.options.buildDir, buildDirEntries)
      return true
    }
    if (!await restoreBuildDir(start)) {
      return false
    }
    await restoreBuildOutputs(nuxt)
    return true
  }

  async function rejectCachedBuild () {
    // removed first, as the next build would restore the same id if this one fails, unless another
    // build has written an entry since
    if (manifest && (await readJson<VueCacheManifest>(manifestFile))?.archive === manifest.archive) {
      await unlink(manifestFile).catch(() => {})
    }
    replacedBuildId = await replaceRestoredBuildId(nuxt)
    if (replacedBuildId) {
      templates = hashTemplates(nuxt, csp)
    }
  }

  const isBuildIdReplaced = () => !!replacedBuildId && replacedBuildId !== resolveBuildId(nuxt)

  /** Whether something compared by the next build may hold an id that the next build will not restore. */
  function hasStaleBuildId () {
    if (!isBuildIdReplaced()) {
      return false
    }
    // a value derived from the id is not found below, and would have every build reject the last one
    if (manifest?.replacedBuildId) {
      return true
    }
    return [getTemplateContents(nuxt, csp), getModuleOptions(nuxt), resolvedClientConfig && getClientConfig(nuxt, resolvedClientConfig)]
      .some(value => hashBuildValue(value) !== hashBuildValue(value, replacedBuildId))
  }

  async function restoreBuildDir (start = Date.now()) {
    let entries = buildDirEntries!
    if (buildDirStats) {
      const stats = await statEntries(nuxt.options.buildDir, entries)
      entries = entries.filter(({ header }) => stats.get(header.name) === buildDirStats!.get(header.name))
    }
    if (!await restoreEntries(nuxt.options.buildDir, entries)) {
      return false
    }
    consola.success(`Restored Vue client and server builds from cache in \`${Date.now() - start}ms\`.`)
    return true
  }

  return {
    hash,
    /** Whether the client was built although `restoreCache` found an entry. */
    isClientRebuilt: () => clientRebuilt,
    async collectCache () {
      if (hasStaleBuildId()) {
        return
      }
      const start = Date.now()
      const archive = await writeBuildDirArchive()
      let client: VueCacheManifest['client']
      const clientArchive = await waitForClientSnapshot()
      if (cachesClientAssets && clientArchive) {
        client = { archive: archive.replace(/\.tar$/, '.client.tar'), state: archive.replace(/\.tar$/, '.client.json') }
        await writeFileAtomic(join(vueDir, client.archive), clientArchive)
        await writeFileAtomic(join(vueDir, client.state), JSON.stringify(saveClientBuildState(nuxt)))
      }
      const [files, publicAssets] = await Promise.all([
        hashBuildInputs(nuxt, VUE_ENVIRONMENTS, key.files),
        hashExtraPublicAssets(nuxt),
      ])
      await writeFileAtomic(manifestFile, JSON.stringify({
        version: nuxt._version,
        buildId: resolveBuildId(nuxt),
        timestamp: resolveBuildTimestamp(nuxt),
        templates,
        publicAssets,
        options,
        clientConfig,
        files,
        archive,
        client,
        replacedBuildId: isBuildIdReplaced(),
      } satisfies VueCacheManifest))
      consola.success(`Cached Vue client and server builds in \`${Date.now() - start}ms\`.`)
    },
    /**
     * On a cache hit whose ssr build could not be reused, replace the cached ssr build (written
     * inside `buildDir`) with the one just built, so that the next build can reuse it.
     */
    async refreshSsrCache () {
      if (!ssrRebuilt || !manifest) {
        return
      }
      const ssrFiles = await hashBuildInputs(nuxt, ['ssr'], key.files)
      for (const [file, digest] of Object.entries(ssrFiles)) {
        if (file in manifest.files && manifest.files[file] !== digest) {
          return
        }
      }
      const archive = await writeBuildDirArchive()
      const files = { ...manifest.files, ...ssrFiles }
      await writeFileAtomic(manifestFile, JSON.stringify({ ...manifest, archive, files } satisfies VueCacheManifest))
    },
    async collectServerCache () {
      const data = await serverArchive
      if (serverRestored || !serverCache || !data) {
        return
      }
      const start = Date.now()
      const archive = `${serverCache.key}.${randomBytes(6).toString('base64url')}.tar`
      await writeFileAtomic(join(serverDir, archive), data)
      await writeFileAtomic(join(serverDir, serverCache.key + '.json'), JSON.stringify({
        version: nuxt._version,
        files: await hashBuildInputs(nuxt, [serverCache.environment], key.files),
        archive,
        entries: serverEntryChunks,
      } satisfies ServerCacheManifest))
      consola.debug(`Cached server build in \`${Date.now() - start}ms\`.`)
    },
    async restoreCache () {
      const hit = await restoreCachedBuild().catch((error) => {
        consola.warn('Failed to read the build cache.', error)
        return false
      })
      if (!hit) {
        await rejectCachedBuild()
      }
      return hit
    },
    /**
     * Vite plugins that skip the client build on a cache hit, and that skip a server build whose
     * output is cached, for server builders that build as Vite environments.
     */
    clientCachePlugins ({ restore }: { restore: boolean }): VitePlugin[] {
      let clientRestore: Promise<void> | undefined
      let emptyPublicDir = false
      const restoreClient = () => {
        clientRestore ??= (async () => {
          const publicDir = useServerBuild(nuxt).output.publicDir()
          if (emptyPublicDir) {
            await emptyDir(publicDir)
          }
          if (!await restoreEntries(publicDir, clientEntries!)) {
            throw new Error('Failed to restore cached client build output.')
          }
        })()
        return clientRestore
      }

      return [
        {
          name: 'nuxt:build-cache:client',
          sharedDuringBuild: true,
          // Runs before any server builder orchestrates the environments, so that the client
          // build is skipped however they are built: `enforce` orders it ahead of every other
          // `pre` hook.
          enforce: 'pre',
          buildApp: {
            order: 'pre',
            async handler (builder) {
              const serverBuild = useServerBuild(nuxt)
              const client = builder.environments.client
              const hit = restore
              try {
                resolvedClientConfig = client?.config
                clientConfig = client && hashClientConfig(nuxt, client.config)
                restore = hit && !!clientConfig && manifest!.clientConfig === clientConfig && await restoreBuildDir()
              } catch (error) {
                consola.warn('Failed to read the build cache.', error)
                restore = false
              }
              clientRebuilt = hit && !restore
              if (clientRebuilt) {
                await rejectCachedBuild()
              }

              if (restore) {
                if (client) {
                  client.isBuilt = true
                  const outDir = resolve(client.config.root, client.config.build.outDir)
                  emptyPublicDir = client.config.build.emptyOutDir ?? isWithinDir(outDir, client.config.root)
                }
                restoreClientBuildState(clientState!, nuxt)
                const ssr = builder.environments.ssr
                if (ssr && !ssr.isBuilt && serverBuild.canReuseSsrBuild) {
                  if (await serverBuild.canReuseSsrBuild(ssr)) {
                    ssr.isBuilt = true
                    await restoreBuildOutputs(nuxt, true)
                  } else {
                    ssrRebuilt = true
                  }
                }
              }

              const build = builder.build.bind(builder)
              builder.build = async (environment) => {
                if (restore) {
                  await restoreClient()
                }
                const restoredOutput = await restoreServerBuild(environment)
                if (restoredOutput) {
                  return restoredOutput as unknown as Awaited<ReturnType<typeof build>>
                }
                // Snapshot the client output as soon as it is built, with whatever plugins wrote
                // beside the bundle, alongside the server build, and before the server builder
                // adds public assets and prerendered pages to the same directory or moves files
                // out of it.
                if (environment.name === 'client' && !restore) {
                  const clientOutput = build(environment)
                  clientBuild = clientOutput
                  const output = await clientOutput
                  clientTar = packDir(resolve(environment.config.root, environment.config.build.outDir), ['**/*'], true).catch(() => undefined)
                  return output
                }
                const output = await build(environment)
                const serverOutputDir = serverBuild.output.serverDir?.()
                if (serverCache?.environment === environment.name && serverOutputDir) {
                  serverEntryChunks = extractEntryChunks(output)
                  serverArchive = packDir(serverOutputDir, ['**/*'], true).catch(() => undefined)
                }
                await waitForClientSnapshot()
                return output
              }

              async function restoreServerBuild (environment: Parameters<typeof build>[0]) {
                const serverOutputDir = serverBuild.output.serverDir?.()
                const serverKey = serverOutputDir && environment.name !== 'client' && await serverBuild.getServerBuildCacheKey?.(environment)
                if (!serverOutputDir || !serverKey) {
                  return undefined
                }
                serverCache = { key: hashValue([hash, templates, options, clientConfig, serverKey]), environment: environment.name }
                const serverManifest = restore ? await readValidManifest<ServerCacheManifest>(nuxt, join(serverDir, serverCache.key + '.json')) : undefined
                const entries = serverManifest && await readTar(join(serverDir, serverManifest.archive))
                if (!entries) {
                  return undefined
                }
                const start = Date.now()
                await emptyDir(serverOutputDir)
                if (!await restoreEntries(serverOutputDir, entries)) {
                  return undefined
                }
                if (environment.name === 'ssr') {
                  await restoreBuildOutputs(nuxt, true)
                }
                environment.isBuilt = true
                serverRestored = true
                consola.success(`Restored server build from cache in \`${Date.now() - start}ms\`.`)
                return { output: serverManifest.entries ?? [] }
              }
            },
          },
        },
        {
          // after the server builder has prepared its output directories, and before it builds
          name: 'nuxt:build-cache:client-restore',
          sharedDuringBuild: true,
          async buildApp () {
            if (restore) {
              await restoreClient()
            }
          },
        },
        {
          name: 'nuxt:build-cache:client-snapshot',
          sharedDuringBuild: true,
          buildApp: {
            order: 'post',
            async handler () {
              await waitForClientSnapshot()
            },
          },
        },
      ]
    },
  }
}

const WATCH_FILE_HOOKS = [
  'buildStart',
  'resolveId',
  'resolveDynamicImport',
  'load',
  'transform',
  'moduleParsed',
  'buildEnd',
  'outputOptions',
  'renderStart',
  'banner',
  'footer',
  'intro',
  'outro',
  'resolveFileUrl',
  'renderChunk',
  'augmentChunkHash',
  'renderError',
  'generateBundle',
  'writeBundle',
] as const satisfies ReadonlyArray<keyof VitePlugin>

/** Records the files each Vite environment bundled, for the build cache to validate. */
export function BuildInputsPlugin (nuxt: Nuxt): VitePlugin {
  const wrappedPlugins = new WeakSet<VitePlugin>()
  const wrappedContexts = new WeakSet<object>()

  function trackWatchFiles (ctx: unknown) {
    if (!ctx || typeof ctx !== 'object' || wrappedContexts.has(ctx) || typeof (ctx as { addWatchFile?: unknown }).addWatchFile !== 'function') {
      return
    }
    wrappedContexts.add(ctx)
    const context = ctx as { environment?: { name?: string }, addWatchFile: (id: string) => void }
    const origAddWatchFile = context.addWatchFile
    context.addWatchFile = function (id: string) {
      if (this.environment?.name) {
        addBuildInputs(nuxt, this.environment.name, [resolve(id)])
      }
      return origAddWatchFile.call(this, id)
    }
  }

  function wrapPlugins (plugins: readonly VitePlugin[]) {
    for (const plugin of plugins) {
      if (!plugin || wrappedPlugins.has(plugin)) {
        continue
      }
      wrappedPlugins.add(plugin)
      for (const hookName of WATCH_FILE_HOOKS) {
        const origHook = plugin[hookName]
        if (!origHook || typeof origHook === 'string') { continue }
        const desc = Object.getOwnPropertyDescriptor(plugin, hookName)
        if (desc && !desc.writable && !desc.set) { continue }
        const origHandler = typeof origHook === 'function' ? origHook : origHook.handler
        if (typeof origHandler !== 'function') { continue }
        const wrapped = function (this: unknown, ...args: unknown[]) {
          trackWatchFiles(this)
          return (origHandler as (...args: unknown[]) => unknown).apply(this, args)
        }
        ;(plugin as unknown as Record<string, unknown>)[hookName] = typeof origHook === 'function'
          ? wrapped
          : { ...origHook, handler: wrapped }
      }
    }
  }

  return {
    name: 'nuxt:build-cache:inputs',
    enforce: 'post',
    sharedDuringBuild: true,
    configResolved (config) {
      wrapPlugins(config.plugins)
    },
    buildApp: {
      order: 'pre',
      handler (builder) {
        for (const environment of Object.values(builder.environments)) {
          wrapPlugins(environment.plugins)
        }
        return Promise.resolve()
      },
    },
    generateBundle () {
      if (this.environment?.name) {
        addBuildInputs(nuxt, this.environment.name, this.getModuleIds())
      }
    },
  }
}

/** Record the files the webpack, rspack or rsbuild client and server builds depend on. */
export function recordBundlerInputs (nuxt: Nuxt) {
  const record = ({ name, stats }: { name: string, stats: { compilation: { fileDependencies: Iterable<string> } } }) => {
    addBuildInputs(nuxt, name === 'server' ? 'ssr' : name, stats.compilation.fileDependencies)
  }
  nuxt.hook('webpack:compiled', record)
  nuxt.hook('rspack:compiled', record)
  nuxt.hook('rsbuild:compiled', record)
}

function extractEntryChunks (output: unknown): CachedEntryChunk[] {
  const outputs = Array.isArray(output) ? output : [output]
  const chunks: CachedEntryChunk[] = []
  for (const item of outputs) {
    if (!item || typeof item !== 'object' || !('output' in item) || !Array.isArray(item.output)) { continue }
    for (const chunk of item.output) {
      if (chunk?.type === 'chunk' && chunk.isEntry && typeof chunk.fileName === 'string') {
        chunks.push({
          type: 'chunk',
          isEntry: true,
          fileName: chunk.fileName,
          ...(chunk.facadeModuleId !== undefined ? { facadeModuleId: chunk.facadeModuleId } : {}),
        })
      }
    }
  }
  return chunks
}

async function emptyDir (dir: string) {
  await rm(dir, { recursive: true, force: true })
  await mkdir(dir, { recursive: true })
}

/**
 * Hash the files the given environments read, other than installed dependencies (pinned by the
 * lockfile), the generated templates (compared as a whole) and files the cache key already covers.
 */
async function hashBuildInputs (nuxt: Nuxt, environments: string[], covered: Set<string>): Promise<Record<string, string>> {
  const files = new Set<string>()
  for (const environment of environments) {
    for (const file of nuxt._buildInputs?.get(environment) ?? []) {
      if (!covered.has(file) && !isInsideNodeModules(file) && !isWithinDir(file, nuxt.options.buildDir)) {
        files.add(file)
      }
    }
  }
  const entries = await mapConcurrent([...files], async (file) => {
    const data = await readFile(file).catch(() => undefined)
    return data ? [relative(nuxt.options.rootDir, file), hashContents(data)] as const : undefined
  })
  return Object.fromEntries(entries.filter(e => !!e).sort(([a], [b]) => a < b ? -1 : 1))
}

async function readJson<T = Record<string, unknown>> (file: string): Promise<T | undefined> {
  try {
    const value = JSON.parse(await readFile(file, 'utf8'))
    return value && typeof value === 'object' && !Array.isArray(value) ? value : undefined
  } catch {
    return undefined
  }
}

const validatedManifests = new WeakMap<Nuxt, Map<string, Promise<boolean>>>()

/**
 * The manifest of a cache entry, as long as it was written by this version of Nuxt and the files
 * it records are unchanged.
 */
async function readValidManifest<T extends CacheManifest = CacheManifest> (nuxt: Nuxt, file: string): Promise<T | undefined> {
  const manifest = await readJson<T>(file)
  if (manifest?.version !== nuxt._version || !manifest.files || typeof manifest.archive !== 'string') {
    return
  }
  let validated = validatedManifests.get(nuxt)
  if (!validated) {
    validated = new Map()
    validatedManifests.set(nuxt, validated)
  }
  const cacheKey = file + '\0' + manifest.archive
  let valid = validated.get(cacheKey)
  if (!valid) {
    valid = validateFiles(nuxt, manifest.files)
    validated.set(cacheKey, valid)
  }
  return await valid ? manifest : undefined
}

async function validateFiles (nuxt: Nuxt, files: Record<string, string>): Promise<boolean> {
  const results = await mapConcurrent(Object.entries(files), async ([name, expected]) => {
    const data = await readFile(resolve(nuxt.options.rootDir, name)).catch(() => undefined)
    return !!data && hashContents(data) === expected
  })
  return results.every(Boolean)
}

const DECLARATION_RE = /\.d\.[cm]?ts$/

/**
 * Hash of the generated app templates, which carry what modules contribute to the Vue build, and
 * of the runtime config the client can see, which a server builder may inline into the client.
 */
function hashTemplates (nuxt: Nuxt, csp?: unknown): string {
  const digest = createHash('sha256')
  const buildDir = nuxt.options.buildDir
  const { config, templates } = getTemplateContents(nuxt, csp)
  digest.update(serialize(config)).update('\0')
  for (const [key, contents] of templates) {
    digest.update(key).update('\0').update(contents.replaceAll(buildDir, '<buildDir>')).update('\0')
  }
  return digest.digest('base64url')
}

function getTemplateContents (nuxt: Nuxt, csp?: unknown) {
  const { buildId: _buildId, ...app } = nuxt.options.runtimeConfig.app ?? {}
  const templates = Object.keys(nuxt.vfs)
    // type declarations are not bundled, and they refer to files relative to `buildDir`
    .filter(key => key.startsWith('#build/') && !key.startsWith('#build/types/') && !DECLARATION_RE.test(key))
    .sort()
    .map(key => [key, nuxt.vfs[key]!] as const)
  return { config: { app, public: nuxt.options.runtimeConfig.public, csp }, templates }
}

async function listPublicFiles (dir: string): Promise<string[]> {
  return (await glob(['**/*'], { cwd: dir, dot: true }).catch(() => [])).sort()
}

/**
 * Hash the URL paths of files in non-layer `nitro.publicAssets` directories outside `buildDir`, and
 * the contents of the scripts and styles among them that `csp:sriHashes` hooks may add the digest of.
 * Snapshotted after a build and checked before restoring so directories populated during the
 * build (such as `node_modules/.cache/nuxt/fonts`) match on the next build.
 */
async function hashExtraPublicAssets (nuxt: Nuxt): Promise<string> {
  const nitro = nuxt.runWithContext(() => tryUseNitro())
  if (!nitro?.options.publicAssets?.length) {
    return ''
  }
  const buildDir = nuxt.options.buildDir
  const localLayerPublicDirs = new Set(
    getLayerDirectories(nuxt)
      .filter((_, index) => !isInsideNodeModules(nuxt.options._layers[index]!.cwd))
      .map(dirs => resolve(dirs.public)),
  )
  const { hasSri } = resolveCspRendererConfig(nuxt)
  const urls = new Set<string>()
  await Promise.all(nitro.options.publicAssets.map(async (asset) => {
    if (!asset?.dir) { return }
    const dir = resolve(nuxt.options.rootDir, asset.dir)
    const baseURL = joinURL('/', asset.baseURL || '/')
    if (isWithinDir(dir, buildDir) || (baseURL === '/' && localLayerPublicDirs.has(dir))) {
      return
    }
    for (const file of await listPublicFiles(dir)) {
      const url = joinURL(baseURL, file)
      const data = hasSri && SRI_FILE_RE.test(file) && await readFile(join(dir, file)).catch(() => undefined)
      urls.add(data ? `${url}\0${hashContents(data)}` : url)
    }
  }))
  return urls.size ? hashValue([...urls].sort()) : ''
}

const SRI_FILE_RE = /\.(?:[cm]?js|css)$/

/**
 * The CSP config with what modules add to it, and hashes of the public scripts and styles that
 * `csp:sriHashes` hooks may add the digest of. A build can contain a policy made from both.
 */
async function getCspBuildInputs (nuxt: Nuxt) {
  const { hasSri, input } = resolveCspRendererConfig(nuxt)
  const dirs = hasSri ? getLayerDirectories(nuxt) : []
  return { input, files: await Promise.all(dirs.map(dirs => hashFiles(nuxt, dirs.public, ['**/*.{js,mjs,cjs,css}'], [], undefined, new Set()))) }
}

/**
 * The bundler is skipped entirely on a cache hit, so the `nuxt/*` build outputs
 * it would normally provide are snapshotted into the cached build directory and
 * replayed on restore. References to files in `buildDir` are stored as placeholders,
 * as it moves into `node_modules/.cache` once `.nuxt` exists.
 */
async function persistBuildOutputs (nuxt: Nuxt) {
  const outputs: Partial<Record<keyof NuxtBuildOutputs, string>> = {}
  const references = getBuildDirReferences(nuxt)
  for (const key of Object.keys(nuxt.buildOutputs) as Array<keyof NuxtBuildOutputs>) {
    let code = String(await nuxt.buildOutputs[key]())
    for (const [reference, placeholder] of references) {
      code = code.replaceAll(reference, placeholder)
    }
    outputs[key] = code
  }
  await writeFile(resolve(nuxt.options.buildDir, BUILD_OUTPUTS_FILE), JSON.stringify(outputs), 'utf8')
}

async function restoreBuildOutputs (nuxt: Nuxt, hasClientBuild = false) {
  const file = resolve(nuxt.options.buildDir, BUILD_OUTPUTS_FILE)
  if (!existsSync(file)) { return }
  const outputs = JSON.parse(await readFile(file, 'utf8')) as Record<keyof NuxtBuildOutputs, string>
  const references = getBuildDirReferences(nuxt)
  for (const key of Object.keys(outputs) as Array<keyof NuxtBuildOutputs>) {
    // `sriHashes` is re-derived from the restored or rebuilt client build so `csp:sriHashes` hooks stay fresh
    if (key === 'sriHashes' && hasClientBuild && nuxt._clientBuildState?.has('sri-hashes')) { continue }
    let code = outputs[key]
    for (const [reference, placeholder] of references) {
      code = code.replaceAll(placeholder, () => reference)
    }
    setBuildOutput(key, () => code, nuxt)
  }
}

/** The url comes first, as it can contain the path. */
function getBuildDirReferences (nuxt: Nuxt): Array<[reference: string, placeholder: string]> {
  const buildDir = nuxt.options.buildDir
  return [
    [directoryToURL(buildDir).href, '<buildDirURL>/'],
    [buildDir + '/', '<buildDir>/'],
  ]
}

interface RestoredBuildId {
  restored: string
  /** The ids that the build was configured with. */
  buildId: string
  appBuildId: string
}

const restoredBuildIds = new WeakMap<Nuxt, RestoredBuildId>()

/**
 * Restore cached buildId before modules are initialised.
 *
 * Modules and the nitro builder require `buildId`, so we must set
 * `nuxt.options.buildId` and `nuxt.options.runtimeConfig.app.buildId`
 * before modules install. This ensures the manifest and all downstream
 * consumers use the same buildId that was used when the Vue build was cached.
 * If the cached build is then not used, `replaceRestoredBuildId` undoes this.
 */
export async function restoreCachedBuildId (nuxt: Nuxt) {
  const manifest = await readValidManifest<VueCacheManifest>(nuxt, join(getBuildCacheDir(nuxt), 'vue', (await getVueBuildKey(nuxt)).hash + '.json'))
  // the id names files inside the manifest directory, so it cannot lead with a dot or name a path
  if (typeof manifest?.buildId !== 'string' || !/^[\w-][\w.-]*$/.test(manifest.buildId)) {
    return
  }

  restoredBuildIds.set(nuxt, { restored: manifest.buildId, buildId: nuxt.options.buildId, appBuildId: resolveBuildId(nuxt) })
  nuxt.options.buildId = manifest.buildId
  nuxt.options.runtimeConfig.app = { ...nuxt.options.runtimeConfig.app, buildId: manifest.buildId }
  if (Number.isSafeInteger(manifest.timestamp)) {
    nuxt._buildTimestamp = manifest.timestamp
  }
  consola.debug(`Restored cached buildId: ${manifest.buildId}`)
}

/**
 * Give a build that cannot use the cached one the id it was configured with and its own timestamp,
 * and compile the templates again, as any of them can use the id.
 *
 * @returns the id that was restored, if there was one
 */
export async function replaceRestoredBuildId (nuxt: Nuxt): Promise<string | undefined> {
  const ids = restoredBuildIds.get(nuxt)
  if (!ids) {
    return
  }
  restoredBuildIds.delete(nuxt)

  const { restored, buildId, appBuildId } = ids
  // a module may have set an id of its own since
  if (nuxt.options.buildId === restored) {
    nuxt.options.buildId = buildId
  }
  // nitro copies the runtime config, and creates the prerenderer from the config it was given
  const nitro = nuxt.runWithContext(() => tryUseNitro())
  for (const config of [nuxt.options.runtimeConfig, nitro?.options.runtimeConfig, nitro?.options._config?.runtimeConfig]) {
    if (config?.app?.buildId === restored) {
      config.app = { ...config.app, buildId: appBuildId }
    }
  }
  nuxt._buildTimestamp = undefined

  await rm(join(nuxt.options.buildDir, 'manifest/meta', `${restored}.json`), { force: true })
  await generateApp(nuxt, nuxt.apps.default!, {
    recompile: true,
    // a template that could not be compiled the first time has already been reported
    filter: template => `#build/${template.filename}` in nuxt.vfs,
  })
  consola.debug(`Replaced restored buildId: ${restored}`)
  return restored
}

const MAX_CACHE_ENTRIES = 10

/**
 * Keep the ten most recent entries of each cache, and remove archives that no entry names once
 * any build that could still be writing them has had time to finish.
 */
export async function cleanupCaches (nuxt: Nuxt) {
  const start = Date.now()
  const cacheDir = getBuildCacheDir(nuxt)
  const staleBefore = Date.now() - 10 * 60 * 1000
  let cleaned = false
  const remove = async (file: string) => {
    cleaned = await unlink(file).then(() => true, () => cleaned)
  }

  for (const dir of ['vue', 'server']) {
    const files = await readdir(join(cacheDir, dir)).catch(() => [] as string[])
    const mtimes = new Map(await Promise.all(files.map(async file => [file, await stat(join(cacheDir, dir, file)).then(s => s.mtimeMs, () => 0)] as const)))
    const manifests = files.filter(file => /^[\w-]+\.json$/.test(file)).sort((a, b) => mtimes.get(b)! - mtimes.get(a)!)
    const evicted = new Set(manifests.slice(MAX_CACHE_ENTRIES).map(file => file.slice(0, -'.json'.length)))
    const referenced = new Set<string>()
    for (const file of manifests.slice(0, MAX_CACHE_ENTRIES)) {
      const manifest = await readJson<VueCacheManifest>(join(cacheDir, dir, file))
      referenced.add(file)
      for (const name of [manifest?.archive, manifest?.client?.archive, manifest?.client?.state]) {
        if (name) { referenced.add(name) }
      }
    }
    for (const file of files) {
      if (!referenced.has(file) && (evicted.has(file.slice(0, file.indexOf('.'))) || mtimes.get(file)! < staleBefore)) {
        await remove(join(cacheDir, dir, file))
      }
    }
  }

  // one file per environment and configuration
  const transformsDir = join(cacheDir, 'transforms')
  const transforms = await readdir(transformsDir).catch(() => [] as string[])
  const transformMtimes = new Map(await Promise.all(transforms.map(async file => [file, await stat(join(transformsDir, file)).then(s => s.mtimeMs, () => 0)] as const)))
  const caches = transforms.filter(file => file.endsWith('.json')).sort((a, b) => transformMtimes.get(b)! - transformMtimes.get(a)!)
  for (const file of transforms) {
    const keep = file.endsWith('.json') ? caches.indexOf(file) < MAX_CACHE_ENTRIES * 2 : transformMtimes.get(file)! >= staleBefore
    if (!keep) {
      await remove(join(transformsDir, file))
    }
  }

  if (cleaned) {
    consola.success(`Cleaned up old build caches in \`${Date.now() - start}ms\`.`)
  }
}

/** Options that do not affect the Vue build, or that only name where it is written. */
const IGNORED_OPTIONS = new Set([
  'buildId',
  'buildDir',
  'typesDir',
  'workspaceDir',
  'serverDir',
  'nitro',
  'runtimeConfig',
  'devServer',
  'devServerHandlers',
  'devtools',
  'logLevel',
  'telemetry',
  'watch',
  'watchers',
  '_layers',
  '_loadOptions',
  '_nuxtConfigFile',
  '_nuxtConfigFiles',
])

/**
 * Options left out once modules have run: records of the modules themselves, and options that only
 * the server build reads, which is compared separately.
 */
const IGNORED_MODULE_OPTIONS = new Set([
  ...IGNORED_OPTIONS,
  'modules',
  '_modules',
  '_installedModules',
  'prerender',
  'routeRules',
  'serverHandlers',
  '_rendererPlugins',
  '_serverPlugins',
  '_serverTemplates',
])

const ROOT_FILES = ['.nuxtrc', '.npmrc', 'package.json', 'tsconfig.json', '.env', '.env.*']

/**
 * The whole layer root is hashed rather than `srcDir` alone, as the build also reads files
 * beside it, such as local modules and the files they or the config read.
 */
function getLayerSourceDirs (layer: NuxtConfigLayer) {
  const rootDir = layer.config.rootDir || layer.cwd
  const dirs = [rootDir]
  for (const dir of [layer.config.srcDir, resolve(rootDir, layer.config.dir?.shared || 'shared')]) {
    if (dir && !isWithinDir(dir, rootDir)) {
      dirs.push(dir)
    }
  }
  return dirs
}

function isInsideDotDir (path: string, root: string) {
  const rel = relative(root, path)
  return rel.startsWith('.') && rel !== '.' && rel !== '..' && !rel.startsWith('../')
}

async function getStaticDistLinks (nuxt: Nuxt, layers: NuxtConfigLayer[]) {
  const roots = [...new Set([nuxt.options.rootDir, ...layers.map(layer => layer.config.rootDir || layer.cwd)].map(dir => resolve(dir)))]
  const configuredOutputs = [
    [nuxt.options.rootDir, nuxt.options.nitro.output] as const,
    ...layers.map(layer => [layer.config.rootDir || layer.cwd, layer.config.nitro?.output] as const),
  ].flatMap(([root, output]) =>
    [output?.dir, output?.publicDir, output?.serverDir]
      .filter((d): d is string => typeof d === 'string' && d.length > 0)
      .map(d => resolve(root, d)),
  ).filter(dir => !roots.some(root => isWithinDir(root, dir)))

  const realOutputs = (await Promise.all(configuredOutputs.map(dir => realpath(dir).then(normalize, () => undefined)))).filter((d): d is string => !!d)
  const outputDirs = [...new Set([...configuredOutputs, ...realOutputs])]

  const links = await Promise.all(roots.map(async (root) => {
    const dist = join(root, 'dist')
    const raw = await readlink(dist).catch(() => undefined)
    if (!raw) { return }
    const [realRoot, realTarget] = await Promise.all([
      realpath(root).then(normalize, () => undefined),
      realpath(dist).then(normalize, () => undefined),
    ])
    const targets = [resolve(root, raw), ...(realTarget ? [realTarget] : [])]
    const isOutput = targets.some(target =>
      isInsideDotDir(target, root)
      || (realRoot ? isInsideDotDir(target, realRoot) : false)
      || outputDirs.some(dir => isWithinDir(target, dir)),
    )
    return isOutput ? dist : undefined
  }))
  return links.filter((p): p is string => !!p)
}

function getLayerIgnorePatterns (nuxt: Nuxt, layer: NuxtConfigLayer, dir: string, distLinks: string[], publicDirs: string[]) {
  const outputDirs = [
    nuxt.options.nitro.output?.dir,
    nuxt.options.nitro.output?.publicDir,
    nuxt.options.nitro.output?.serverDir,
  ].filter((d): d is string => typeof d === 'string' && d.length > 0)
    .map(d => resolve(nuxt.options.rootDir, d))
    .concat(distLinks)
    .map(d => relative(dir, d))
    .filter(rel => rel && rel !== '..' && !rel.startsWith('../'))
    .map(rel => `${rel}/**`)

  const ignore = [
    '**/node_modules/**',
    `${relative(dir, layer.config.serverDir || join(layer.cwd, 'server'))}/**`,
    ...publicDirs.map(p => `${relative(dir, p)}/**`),
    `${relative(dir, nuxt.options.buildDir)}/**`,
    `${relative(dir, nuxt.options.typesDir || nuxt.options.buildDir)}/**`,
    ...outputDirs,
    // negated patterns are applied once the files are listed
    ...nuxt.runWithContext(() => resolveIgnorePatterns(dir)).filter(pattern => pattern && pattern[0] !== '!'),
  ]
  return ignore.filter(pattern => !pattern.startsWith('../'))
}

interface VueBuildKey {
  hash: string
  /** Absolute paths of the files whose contents the hash covers. */
  files: Set<string>
}

const vueBuildKeys = new WeakMap<Nuxt, Promise<VueBuildKey>>()

function getVueBuildKey (nuxt: Nuxt): Promise<VueBuildKey> {
  let key = vueBuildKeys.get(nuxt)
  if (!key) {
    key = computeVueBuildKey(nuxt)
    vueBuildKeys.set(nuxt, key)
  }
  return key
}

/**
 * The cache key of the Vue build: the resolved options before modules are installed, the
 * installed dependencies, the environment variables Vite inlines, and the source files of
 * every local layer. What modules contribute is compared through the options and the generated
 * templates once they have run, and files outside the source directories through a record of the
 * files each build read.
 */
async function computeVueBuildKey (nuxt: Nuxt): Promise<VueBuildKey> {
  const start = Date.now()
  // taken before anything is awaited, so that they do not depend on timing
  const options = hashValue(getHashedOptions(nuxt))
  const envPrefix = [nuxt.options.vite?.envPrefix ?? 'VITE_'].flat().filter(Boolean) as string[]
  const env = Object.entries(process.env)
    .filter(([name]) => name === 'NODE_ENV' || name === 'SOURCE_DATE_EPOCH' || envPrefix.some(prefix => name.startsWith(prefix)))
    .sort(([a], [b]) => a < b ? -1 : 1)

  const [{ layers, files }, dependencies] = await Promise.all([hashLayers(nuxt), getDependencyHash(nuxt)])
  const hash = hashValue({ format: CACHE_FORMAT_VERSION, version: nuxt._version, options, dependencies, env, layers })

  consola.debug(`Computed \`vue\` build hash in \`${Date.now() - start}ms\`.`)

  return { hash, files }
}

async function hashLayers (nuxt: Nuxt) {
  const files = new Set<string>()
  const layerDirs = getLayerDirectories(nuxt)
  const allPublicDirs = layerDirs.map(dirs => resolve(dirs.public))
  // the glob already leaves out what the ignore patterns match, unless a pattern re-includes files
  const isIgnored = nuxt.runWithContext(() => resolveIgnorePatterns()).some(pattern => pattern.startsWith('!')) ? createIsIgnored(nuxt) : undefined
  const localLayers = nuxt.options._layers
    .map((layer, index) => ({ layer, publicDir: allPublicDirs[index]! }))
    .filter(({ layer }) => !isInsideNodeModules(layer.cwd))
  const distLinks = await getStaticDistLinks(nuxt, localLayers.map(({ layer }) => layer))
  const layers = await Promise.all(localLayers.map(async ({ layer, publicDir }) => {
    const rootDir = layer.config.rootDir || layer.cwd
    const [src, root, publicFiles] = await Promise.all([
      Promise.all(getLayerSourceDirs(layer).map(dir => hashFiles(nuxt, dir, ['**'], getLayerIgnorePatterns(nuxt, layer, dir, distLinks, allPublicDirs), isIgnored, files))),
      hashFiles(nuxt, rootDir, ROOT_FILES, [], undefined, files),
      listPublicFiles(publicDir),
    ])
    return { src: src.flat(), root, publicFiles }
  }))
  return { layers, files }
}

function getHashedOptions (nuxt: Nuxt, ignored = IGNORED_OPTIONS, seen?: WeakMap<object, unknown>) {
  const options: Record<string, unknown> = {}
  for (const key in nuxt.options) {
    if (!ignored.has(key)) {
      options[key] = nuxt.options[key as keyof typeof nuxt.options]
    }
  }
  return normalizePaths(options, getPathReplacements(nuxt), seen)
}

function getPathReplacements (nuxt: Nuxt): Array<[string, string]> {
  const { buildDir, rootDir, typesDir } = nuxt.options
  // by default, `buildDir` and `typesDir` are the same directory until `buildDir` moves
  const hasMoved = typesDir === join(rootDir, '.nuxt') && buildDir === join(rootDir, 'node_modules/.cache/nuxt/.nuxt')
  return [
    [buildDir, '<buildDir>'],
    ...hasMoved ? [[typesDir, '<buildDir>'] as [string, string]] : [],
    [relative(rootDir, buildDir), '<buildDir>'],
  ]
}

/**
 * Hash of the options once modules have run. Functions are compared by their source, so values that
 * a bundler plugin closes over are not covered.
 */
function hashModuleOptions (nuxt: Nuxt): string {
  return hashBuildValue(getModuleOptions(nuxt), nuxt.options.buildDir)
}

function getModuleOptions (nuxt: Nuxt) {
  // a plugin can expose these instances, which hold state that differs in every build
  const instances = [nuxt, tryUseNitro()].filter(instance => !!instance)
  const seen = new WeakMap<object, unknown>(instances.map(instance => [instance, '<instance>']))
  // the output of the templates is compared instead
  seen.set(nuxt.options.build.templates, '<templates>')
  return getHashedOptions(nuxt, IGNORED_MODULE_OPTIONS, seen)
}

/** Hash of the resolved Vite config that determines the client output, wherever that is written. */
function hashClientConfig (nuxt: Nuxt, config: BuildEnvironment['config']): string {
  return hashBuildValue(getClientConfig(nuxt, config), nuxt.options.buildDir)
}

function getClientConfig (nuxt: Nuxt, config: BuildEnvironment['config']) {
  const { outDir: _outDir, emptyOutDir: _emptyOutDir, ...build } = config.build
  return normalizePaths({
    root: config.root,
    base: config.base,
    mode: config.mode,
    keepProcessEnv: config.keepProcessEnv,
    legacy: config.legacy,
    define: config.define,
    resolve: config.resolve,
    css: config.css,
    json: config.json,
    oxc: config.oxc,
    env: config.env,
    html: config.html,
    worker: config.worker,
    experimental: config.experimental,
    // `assetsInclude` is resolved to a function that closes over these patterns
    assetsInclude: config.rawAssetsInclude,
    // `rollupOptions` is an alias of `rolldownOptions`
    build: { ...build, rolldownOptions: { ...build.rolldownOptions, plugins: undefined }, rollupOptions: undefined },
    plugins: config.plugins.map(plugin => plugin.name),
  }, getPathReplacements(nuxt))
}

/**
 * Replace paths that vary between otherwise identical builds, such as `buildDir` (which moves
 * into `node_modules/.cache` once `.nuxt` exists), in every string within `value`.
 */
function normalizePaths (value: unknown, replacements: Array<[string, string]>, seen = new WeakMap<object, unknown>()): unknown {
  if (typeof value === 'string') {
    for (const [path, replacement] of replacements) {
      if (value === path || value.startsWith(path + '/')) {
        return replacement + value.slice(path.length)
      }
    }
    return value
  }
  if (!value || typeof value !== 'object' || (Object.getPrototypeOf(value) !== Object.prototype && !Array.isArray(value))) {
    return value
  }
  if (seen.has(value)) {
    return seen.get(value)
  }
  if (Array.isArray(value)) {
    const out: unknown[] = []
    seen.set(value, out)
    for (const item of value) {
      out.push(normalizePaths(item, replacements, seen))
    }
    return out
  }
  const out: Record<string, unknown> = {}
  seen.set(value, out)
  for (const key in value) {
    out[key] = normalizePaths((value as Record<string, unknown>)[key], replacements, seen)
  }
  return out
}

function hashValue (value: unknown): string {
  return createHash('sha256').update(serialize(value)).digest('base64url')
}

function hashContents (data: Uint8Array): string {
  return createHash('sha256').update(data).digest('base64url')
}

async function hashFiles (nuxt: Nuxt, dir: string, patterns: string[], ignore: string[], isIgnored: ((path: string) => boolean) | undefined, files: Set<string>) {
  const names = await glob(patterns, { cwd: dir, ignore })
  const entries = await mapConcurrent(names, async (name) => {
    const path = resolve(dir, name)
    if (isIgnored?.(path)) { return }
    const data = await readFile(path).catch(() => undefined)
    if (!data) { return }
    files.add(path)
    return [relative(nuxt.options.rootDir, path), hashContents(data)] as const
  })
  return entries.filter(e => !!e).sort(([a], [b]) => a < b ? -1 : 1)
}

async function mapConcurrent<T, R> (items: T[], fn: (item: T) => Promise<R>, concurrency = 64): Promise<R[]> {
  const results: R[] = Array.from({ length: items.length })
  let cursor = 0
  await Promise.all(Array.from({ length: Math.min(concurrency, items.length) }, async () => {
    while (cursor < items.length) {
      const index = cursor++
      results[index] = await fn(items[index]!)
    }
  }))
  return results
}

type FileWithMeta = {
  name: string
  data: Uint8Array
  attrs: {
    mtime: number
    size: number
    mode: number
  }
}

async function readFileWithMeta (dir: string, fileName: string, count = 0): Promise<FileWithMeta | 'skip' | undefined> {
  let fd: FileHandle | undefined = undefined

  try {
    fd = await open(resolve(dir, fileName))
    const stats = await fd.stat()

    if (!stats?.isFile()) { return 'skip' }

    const mtime = stats.mtime.getTime()
    const data = await fd.readFile()

    // retry if file has changed during read
    if ((await fd.stat()).mtime.getTime() !== mtime) {
      await fd.close()
      fd = undefined
      if (count < 5) {
        return await readFileWithMeta(dir, fileName, count + 1)
      }
      buildDiagnostics.NUXT_B1010({ file: fileName })
      return
    }

    return {
      name: fileName,
      data,
      attrs: {
        mtime,
        size: stats.size,
        mode: stats.mode & 0o777,
      },
    }
  } catch (err) {
    buildDiagnostics.NUXT_B1011({ file: fileName, cause: err })
  } finally {
    await fd?.close()
  }
}

type TarEntries = Awaited<ReturnType<typeof unpackTar>>

/** The entries of a cache archive, or `undefined` when it is missing, unreadable or empty. */
async function readTar (cacheFile: string): Promise<TarEntries | undefined> {
  if (!existsSync(cacheFile)) {
    return
  }
  try {
    const files = await unpackTar(await readFile(cacheFile))
    return files.length ? files : undefined
  } catch (err) {
    buildDiagnostics.NUXT_B1011({ file: cacheFile, cause: err })
  }
}

/** The size and change time (which cannot be set, unlike `mtime`) of the file at the path of each entry, if there is one. */
async function statEntries (cwd: string, files: TarEntries): Promise<Map<string, string | undefined>> {
  return new Map(await mapConcurrent(files, async ({ header }) => {
    const stats = await stat(resolve(cwd, header.name)).catch(() => undefined)
    return [header.name, stats && `${stats.ctimeMs}:${stats.size}`] as const
  }))
}

async function restoreEntries (cwd: string, files: TarEntries): Promise<boolean> {
  const cwdWithSlash = resolve(cwd) + '/'
  const validFiles: Array<{ name: string, filePath: string, data: Uint8Array, mtime: number, mode?: number }> = []
  const dirs = new Set<string>()
  let ok = true

  for (const file of files) {
    const name = file.header.name
    const filePath = resolve(cwd, name)
    if (!filePath.startsWith(cwdWithSlash)) {
      buildDiagnostics.NUXT_B1012({ path: name })
      ok = false
      continue
    }
    dirs.add(dirname(filePath))
    validFiles.push({
      name,
      filePath,
      data: file.data ?? new Uint8Array(0),
      mtime: file.header.mtime?.getTime() ?? 0,
      mode: file.header.mode,
    })
  }

  await Promise.all([...dirs].map(dir => mkdir(dir, { recursive: true })))

  await mapConcurrent(validFiles, async ({ name, filePath, data, mtime, mode }) => {
    let fd: FileHandle | undefined
    try {
      // Stat before open('w') since it truncates the file
      const existingStats = await stat(filePath).catch(() => null)
      const needsExec = mode !== undefined && (mode & 0o111) !== 0
      const modeChanged = mode !== undefined && existingStats !== null && (existingStats.mode & 0o111) !== (mode & 0o111)
      if (existingStats?.isFile() && existingStats.size === data.byteLength && Buffer.from(data).equals(await readFile(filePath))) {
        if (modeChanged) {
          await chmod(filePath, mode & 0o777)
        }
        return
      }
      fd = await open(filePath, 'w')
      await fd.writeFile(data)
      await fd.close()
      fd = undefined
      if (mode !== undefined && (needsExec || modeChanged)) {
        await chmod(filePath, mode & 0o777)
      }
      if (mtime) {
        await utimes(filePath, new Date(mtime), new Date(mtime))
      }
    } catch (err) {
      ok = false
      buildDiagnostics.NUXT_B1013({ file: name, cause: err })
    } finally {
      await fd?.close()
    }
  }, 32)
  return ok
}

async function packDir (dir: string, patterns: string[], dot: boolean): Promise<Uint8Array> {
  return packFiles(dir, await glob(patterns, { cwd: dir, dot }))
}

async function packFiles (dir: string, names: string[]): Promise<Uint8Array> {
  const files = await mapConcurrent(names, name => readFileWithMeta(dir, name))
  const entries: FileWithMeta[] = []
  for (const file of files) {
    if (!file) {
      throw new Error('Failed to read all files for build cache archive.')
    }
    if (file !== 'skip') {
      entries.push(file)
    }
  }
  return packTar(entries.map(({ name, data, attrs }) => ({
    header: {
      name,
      size: data.byteLength,
      mtime: new Date(attrs.mtime),
      mode: attrs.mode,
    },
    body: data,
  })))
}

/** Write to a temporary file first, so that a concurrent build never reads a partial cache entry. */
async function writeFileAtomic (file: string, data: string | Uint8Array) {
  await mkdir(dirname(file), { recursive: true })
  const tmpFile = `${file}.${process.pid}.${randomBytes(4).toString('hex')}.tmp`
  try {
    await writeFile(tmpFile, data)
    await rename(tmpFile, file)
  } catch (error) {
    await unlink(tmpFile).catch(() => {})
    throw error
  }
}
