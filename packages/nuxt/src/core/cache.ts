import { mkdir, open, readFile, stat, unlink, writeFile } from 'node:fs/promises'
import type { FileHandle } from 'node:fs/promises'
import { existsSync } from 'node:fs'
import { createIsIgnored, setBuildOutput } from '@nuxt/kit'
import { buildDiagnostics, resolveBuildId, restoreClientBuildState, saveClientBuildState, setServerBuild, useServerBuild } from '@nuxt/kit/internal'
import type { Nuxt, NuxtBuildOutputs, NuxtConfig, NuxtConfigLayer } from '@nuxt/schema'
import type { NuxtClientChunkLoading } from '@nuxt/schema/internal'
import { hash, serialize } from 'ohash'
import { glob } from 'tinyglobby'
import { consola } from 'consola'
import { basename, dirname, join, relative, resolve } from 'pathe'
import { packTar, unpackTar } from 'modern-tar'
import type { Plugin as VitePlugin } from 'vite'

export async function getVueHash (nuxt: Nuxt) {
  const hash = await getVueBuildHash(nuxt)

  const cacheFile = join(getCacheDir(nuxt), 'vue', hash + '.tar')
  const buildIdCacheFile = cacheFile.replace('.tar', '.buildid')
  const clientCacheFile = cacheFile.replace('.tar', '.client.tar')
  const clientStateFile = cacheFile.replace('.tar', '.client.json')

  // When Nitro builds as a Vite environment the client bundle is written to
  // `output.publicDir`, outside `buildDir`, so it needs its own cache entry.
  const cachesClientAssets = !useServerBuild(nuxt).buildsSeparately
  let clientFiles: string[] = []
  let clientState: Record<string, unknown> | undefined

  return {
    hash,
    async collectCache () {
      const start = Date.now()
      await persistBuildOutputs(nuxt)
      await writeCache(nuxt.options.buildDir, nuxt.options.buildDir, cacheFile)
      if (cachesClientAssets && clientFiles.length) {
        const publicDir = useServerBuild(nuxt).output.publicDir()
        await writeCache(publicDir, publicDir, clientCacheFile, clientFiles)
        await writeFile(clientStateFile, JSON.stringify({ version: nuxt._version, state: saveClientBuildState(nuxt) }))
      }

      // Cache buildId so it can be restored before modules are initialised on the next build
      await mkdir(dirname(buildIdCacheFile), { recursive: true })
      await writeFile(buildIdCacheFile, resolveBuildId(nuxt))

      const elapsed = Date.now() - start
      consola.success(`Cached Vue client and server builds in \`${elapsed}ms\`.`)
    },
    async restoreCache () {
      const start = Date.now()
      if (cachesClientAssets) {
        clientState = existsSync(clientCacheFile) ? await readClientState(clientStateFile, nuxt._version) : undefined
        if (!clientState) {
          return false
        }
      }
      const res = await restoreCacheFromFile(nuxt.options.buildDir, cacheFile)
      const elapsed = Date.now() - start
      if (res) {
        await restoreBuildOutputs(nuxt)
        consola.success(`Restored Vue client and server builds from cache in \`${elapsed}ms\`.`)
      }
      return res
    },
    clientCachePlugin (options: { restore: boolean }): VitePlugin {
      return {
        name: 'nuxt:build-cache:client',
        sharedDuringBuild: true,
        // On a cache miss, record exactly what the client build emitted so the
        // same set can be replayed on a hit: the bundle is written to
        // `output.publicDir`, which by then also holds copied public assets and
        // prerendered pages that must not be cached.
        writeBundle (_options, bundle) {
          if (this.environment?.name === 'client') {
            clientFiles = Object.keys(bundle)
          }
        },
        // Nitro still needs to build on a cache hit, to prerender and to emit
        // `.output/server`. Its orchestrator skips any environment reporting
        // `isBuilt`, so flagging the client environment leaves the nitro
        // environment to build as usual. The ssr environment reads inputs the
        // cache key does not cover, so the server builder decides whether its
        // restored output can be reused.
        //
        // Restoring here rather than before the build starts is deliberate:
        // nitro empties `output.publicDir` from its own `buildApp` hook, which
        // is ordered `pre` and so runs first.
        ...options.restore
          ? {
              async buildApp (builder) {
                await restoreCacheFromFile(useServerBuild(nuxt).output.publicDir(), clientCacheFile)
                restoreClientBuildState(clientState!, nuxt)
                const client = builder.environments.client
                if (client) {
                  client.isBuilt = true
                }
                const ssr = builder.environments.ssr
                if (ssr && !ssr.isBuilt && await useServerBuild(nuxt).canReuseSsrBuild?.(ssr)) {
                  ssr.isBuilt = true
                }
              },
            }
          : {},
      }
    },
  }
}

const BUILD_OUTPUTS_FILE = 'build-outputs.json'
const CACHE_FORMAT_VERSION = 3

interface CachedBuildOutputs {
  outputs: Partial<Record<keyof NuxtBuildOutputs, string>>
  clientChunks?: NuxtClientChunkLoading
}

/**
 * The bundler is skipped entirely on a cache hit, so what it would normally tell the server
 * build is snapshotted into the cached build directory and replayed on restore: the `nuxt/*`
 * build outputs, and how the client build requests its chunks.
 */
async function persistBuildOutputs (nuxt: Nuxt) {
  const outputs: CachedBuildOutputs['outputs'] = {}
  for (const key of Object.keys(nuxt.buildOutputs) as Array<keyof NuxtBuildOutputs>) {
    outputs[key] = String(await nuxt.buildOutputs[key]())
  }
  const cached: CachedBuildOutputs = { outputs, clientChunks: useServerBuild(nuxt).input.clientChunks }
  await writeFile(resolve(nuxt.options.buildDir, BUILD_OUTPUTS_FILE), JSON.stringify(cached), 'utf8')
}

async function restoreBuildOutputs (nuxt: Nuxt) {
  const file = resolve(nuxt.options.buildDir, BUILD_OUTPUTS_FILE)
  if (!existsSync(file)) { return }
  const { outputs, clientChunks } = JSON.parse(await readFile(file, 'utf8')) as CachedBuildOutputs
  for (const key of Object.keys(outputs) as Array<keyof NuxtBuildOutputs>) {
    const code = outputs[key]!
    setBuildOutput(key, () => code, nuxt)
  }
  if (clientChunks) {
    setServerBuild({ input: { clientChunks } }, nuxt)
  }
}

/**
 * Restore cached buildId before modules are initialised.
 *
 * Modules and the nitro builder require `buildId`, so we must set
 * `nuxt.options.buildId` and `nuxt.options.runtimeConfig.app.buildId`
 * before modules install. This ensures the manifest and all downstream
 * consumers use the same buildId that was used when the Vue build was cached.
 */
export async function restoreCachedBuildId (nuxt: Nuxt) {
  const buildIdCacheFile = join(getCacheDir(nuxt), 'vue', await getVueBuildHash(nuxt) + '.buildid')

  if (!existsSync(buildIdCacheFile)) {
    return
  }

  const cachedBuildId = (await readFile(buildIdCacheFile, 'utf-8')).trim()
  // the id names files inside the manifest directory, so it cannot lead with a dot or name a path
  if (!cachedBuildId || !/^[\w-][\w.-]*$/.test(cachedBuildId)) {
    return
  }

  nuxt.options.buildId = cachedBuildId
  nuxt.options.runtimeConfig.app = { ...nuxt.options.runtimeConfig.app, buildId: cachedBuildId }
  consola.debug(`Restored cached buildId: ${cachedBuildId}`)
}

export async function cleanupCaches (nuxt: Nuxt) {
  const start = Date.now()
  const caches = await glob(['*/*.tar', '*/*.client.json', '*/*.buildid'], {
    cwd: getCacheDir(nuxt),
    absolute: true,
  })
  const entries = new Map<string, { files: string[], mtime: number }>()
  for (const cache of caches) {
    const name = basename(cache)
    const key = join(dirname(cache), name.slice(0, name.indexOf('.')))
    const mtime = await stat(cache).then(r => r.mtime.getTime()).catch(() => 0)
    const entry = entries.get(key) ?? { files: [], mtime: 0 }
    entry.files.push(cache)
    entry.mtime = Math.max(entry.mtime, mtime)
    entries.set(key, entry)
  }
  if (entries.size > 10) {
    const sorted = [...entries.values()].sort((a, b) => a.mtime - b.mtime)
    for (const { files } of sorted.slice(0, sorted.length - 10)) {
      for (const file of files) {
        await unlink(file)
      }
    }
    const elapsed = Date.now() - start
    consola.success(`Cleaned up old build caches in \`${elapsed}ms\`.`)
  }
}

type HashSource = { name: string, data: any }

/** Config that does not affect the Vue build */
const ignoredConfig: Partial<Record<keyof NuxtConfig, undefined>> = {
  buildId: undefined,
  serverDir: undefined,
  nitro: undefined,
  devServer: undefined,
  runtimeConfig: undefined,
  logLevel: undefined,
  devServerHandlers: undefined,
  devtools: undefined,
}

function getLayerSourceDirs (layer: NuxtConfigLayer) {
  const srcDir = layer.config.srcDir || layer.cwd
  // `shared/` is resolved from the layer root, so it is outside `srcDir` when using an `app/` directory
  const sharedDir = resolve(layer.config.rootDir || layer.cwd, layer.config.dir?.shared || 'shared')
  return relative(srcDir, sharedDir).startsWith('../') ? [srcDir, sharedDir] : srcDir
}

function getLayerSourcePatterns (layer: NuxtConfigLayer) {
  const srcDir = layer.config.srcDir || layer.cwd
  return [
    '**',
    `!${relative(srcDir, layer.config.serverDir || join(layer.cwd, 'server'))}/**`,
    `!${relative(srcDir, resolve(layer.cwd, layer.config.dir?.public || 'public'))}/**`,
    '!node_modules/**',
    '!nuxt.config.*',
  ]
}

const vueBuildHashes = new WeakMap<Nuxt, string>()

async function getVueBuildHash (nuxt: Nuxt): Promise<string> {
  const cached = vueBuildHashes.get(nuxt)
  if (cached) {
    return cached
  }

  const start = Date.now()
  const hashSources: HashSource[] = []

  // include in the build hash so a cache format change misses older caches
  hashSources.push({ name: 'cache-format', data: CACHE_FORMAT_VERSION })

  // Layers
  let layerCtr = 0
  for (const layer of nuxt.options._layers) {
    if (layer.cwd.includes('node_modules')) { continue }

    const layerName = `layer#${layerCtr++}`
    hashSources.push({
      name: `${layerName}:config`,
      data: serialize({ ...layer.config, ...ignoredConfig }),
    })

    const normalizeFiles = (files: Awaited<ReturnType<typeof readFilesRecursive>>) => files.map(f => ({
      name: f.name,
      size: f.attrs?.size,
      data: hash(f.data),
    })).sort((a, b) => a.name.localeCompare(b.name))

    const isIgnored = createIsIgnored(nuxt)
    const sourceFiles = await readFilesRecursive(getLayerSourceDirs(layer), {
      shouldIgnore: isIgnored,
      cwd: nuxt.options.rootDir,
      patterns: getLayerSourcePatterns(layer),
    })

    hashSources.push({
      name: `${layerName}:src`,
      data: normalizeFiles(sourceFiles),
    })

    const rootFiles = await readFilesRecursive(layer.config?.rootDir || layer.cwd, {
      shouldIgnore: isIgnored,
      cwd: nuxt.options.rootDir,
      patterns: [
        '.nuxtrc',
        '.npmrc',
        'package.json',
        'package-lock.json',
        'yarn.lock',
        'pnpm-lock.yaml',
        'tsconfig.json',
        'bun.lock',
        'bun.lockb',
      ],
    })

    hashSources.push({
      name: `${layerName}:root`,
      data: normalizeFiles(rootFiles),
    })
  }

  hashSources.sort((a, b) => a.name.localeCompare(b.name))

  const res = hash(hashSources)
  vueBuildHashes.set(nuxt, res)

  consola.debug(`Computed \`vue\` build hash in \`${Date.now() - start}ms\`.`)

  return res
}

type FileWithMeta = {
  name: string
  data: Uint8Array
  attrs: {
    mtime: number
    size: number
  }
}

interface ReadFilesRecursiveOptions {
  /** Called with the absolute path of each matched file. */
  shouldIgnore?: (path: string) => boolean
  patterns: string[]
  cwd: string
}

async function readFilesRecursive (dir: string | string[], opts: ReadFilesRecursiveOptions): Promise<FileWithMeta[]> {
  if (Array.isArray(dir)) {
    return (await Promise.all(dir.map(d => readFilesRecursive(d, opts)))).flat()
  }

  const files = await glob(opts.patterns, { cwd: dir })

  const fileEntries = await Promise.all(files.map(async (fileName) => {
    if (!opts.shouldIgnore?.(resolve(dir, fileName))) {
      const file = await readFileWithMeta(dir, fileName)
      if (!file) { return }
      return {
        ...file,
        name: relative(opts.cwd, join(dir, file.name)),
      }
    }
  }))

  return fileEntries.filter(Boolean) as FileWithMeta[]
}

async function readFileWithMeta (dir: string, fileName: string, count = 0): Promise<FileWithMeta | undefined> {
  let fd: FileHandle | undefined = undefined

  try {
    fd = await open(resolve(dir, fileName))
    const stats = await fd.stat()

    if (!stats?.isFile()) { return }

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
      },
    }
  } catch (err) {
    buildDiagnostics.NUXT_B1011({ file: fileName, cause: err })
  } finally {
    await fd?.close()
  }
}

async function readClientState (file: string, version: string): Promise<Record<string, unknown> | undefined> {
  try {
    const { version: savedVersion, state } = JSON.parse(await readFile(file, 'utf8')) ?? {}
    if (savedVersion !== version) { return }
    return state && typeof state === 'object' && !Array.isArray(state) ? state : undefined
  } catch {
    return undefined
  }
}

async function restoreCacheFromFile (cwd: string, cacheFile: string) {
  if (!existsSync(cacheFile)) {
    return false
  }

  const cwdWithSlash = resolve(cwd) + '/'
  const files = await unpackTar(await readFile(cacheFile))
  for (const file of files) {
    const name = file.header.name
    let fd: FileHandle | undefined = undefined
    try {
      const filePath = resolve(cwd, name)

      // Prevent path traversal attacks
      if (!filePath.startsWith(cwdWithSlash)) {
        buildDiagnostics.NUXT_B1012({ path: name })
        continue
      }

      await mkdir(dirname(filePath), { recursive: true })

      // Stat before open('w') since it truncates the file
      const existingStats = await stat(filePath).catch(() => null)
      const cachedSize = file.data?.byteLength ?? 0
      if (existingStats?.isFile() && existingStats.size === cachedSize) {
        const lastModified = file.header.mtime?.getTime() ?? 0
        if (existingStats.mtime.getTime() >= lastModified) {
          consola.debug(`Skipping \`${name}\` (up to date or newer than cache)`)
          continue
        }
      }

      fd = await open(filePath, 'w')
      await fd.writeFile(file.data!)
    } catch (err) {
      buildDiagnostics.NUXT_B1013({ file: name, cause: err })
    } finally {
      await fd?.close()
    }
  }
  return true
}

async function writeCache (cwd: string, sources: string | string[], cacheFile: string, patterns = ['**/*', '!analyze/**', '!app-secret']) {
  const fileEntries = await readFilesRecursive(sources, {
    patterns,
    cwd,
  })
  const tarData = await packTar(fileEntries.map(({ name, data, attrs }) => ({
    header: {
      name,
      size: data.byteLength,
      mtime: new Date(attrs.mtime),
    },
    body: data,
  })))
  await mkdir(dirname(cacheFile), { recursive: true })
  await writeFile(cacheFile, tarData)
}

function getCacheDir (nuxt: Nuxt) {
  let cacheDir = join(nuxt.options.workspaceDir, 'node_modules')
  if (!existsSync(cacheDir)) {
    for (const dir of nuxt.options.modulesDir.toSorted((a, b) => a.length - b.length)) {
      if (existsSync(dir)) {
        cacheDir = dir
        break
      }
    }
  }
  return join(cacheDir, '.cache/nuxt/builds')
}
