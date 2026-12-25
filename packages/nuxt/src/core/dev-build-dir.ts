import { readFile, readdir, realpath, stat } from 'node:fs/promises'
import { join, normalize, relative, resolve } from 'pathe'
import { withTrailingSlash } from 'ufo'
import { addDevServerHandler } from '@nuxt/kit'
import { isWithinDir, parseNodeModulePath } from '@nuxt/kit/internal'
import type { Nuxt, NuxtTemplate, RequestEvent } from 'nuxt/schema'

import { createLocalDevGuard } from './chrome-devtools.ts'
import { APP_SECRET_FILE } from './app-secret.ts'

/**
 * In development, the build directory is served at `/.nuxt/` with the virtual files that
 * exist only in memory, so that agents and devtools can read everything Nuxt generated.
 *
 * - a directory (`/.nuxt/`, `/.nuxt/types/`) lists its files as markdown
 * - a file (`/.nuxt/routes.mjs`) returns its contents as plain text
 * - a virtual module without a path (`#nitro/virtual/app`) is at `/.nuxt/@id/<encoded id>`
 * - `accept: application/json` returns either as JSON
 */
const BUILD_DIR_URL = '/.nuxt/'
const BUILD_DIR_PATH_RE = /^\/\.nuxt(?:\/|$)/
const ID_PREFIX = '@id/'
/** build output, caches and dev server state: omitted from listings, though still readable */
const UNLISTED_DIRS = new Set(['dist', 'cache', 'manifest', 'vite'])
const UNLISTED_FILES = new Set(['nuxt.lock', 'nuxt.json'])
/** files and server output directories that contain secrets (such as `appSecret`) and must not be served */
const PRIVATE_FILES = new Set([APP_SECRET_FILE])
const PRIVATE_DIRS = new Set(['dev', 'prerender'])
const PRIVATE_MODULES = new Set([
  '#nitro/virtual/runtime-config',
  '#internal/nuxt/runtime-config-schema',
  'virtual:nuxt-vite-server/runtime-config',
])
const WIN32_SEPARATOR_RE = /\\/
const TEXT_TYPE = 'text/plain; charset=utf-8'

interface BuildDirEntry {
  /** Path relative to the build directory, or `@id/<encoded id>` for a virtual module without one. */
  path: string
  /** Whether the file exists only in memory. */
  virtual: boolean
  /** The package or project file that added it, if known. */
  source?: string
}

interface BuildDirResponse {
  status: number
  type: string
  body: string
}

function isPrivatePath (relativePath: string): boolean {
  const lower = relativePath.toLowerCase()
  if (PRIVATE_FILES.has(lower)) {
    return true
  }
  const slash = lower.indexOf('/')
  return PRIVATE_DIRS.has(slash === -1 ? lower : lower.slice(0, slash))
}

function isPrivateModuleId (id: string, buildDir: string): boolean {
  if (PRIVATE_MODULES.has(id)) {
    return true
  }
  const modulePath = id.startsWith('#build/') ? resolve(buildDir, id.slice('#build/'.length)) : normalize(id)
  return isWithinDir(modulePath, buildDir) && isPrivatePath(relative(buildDir, modulePath))
}

function listModuleIds (nuxt: Nuxt) {
  const buildDir = resolve(nuxt.options.buildDir)
  // each template is stored under its absolute path and its `#build/` alias
  const ids = Object.keys(nuxt.vfs).filter(id => !id.startsWith('#build/') && !isWithinDir(id, buildDir) && !WIN32_SEPARATOR_RE.test(id))
  for (const source of nuxt._vfsSources || []) {
    ids.push(...source.keys())
  }
  return [...new Set(ids)].filter(id => !isPrivateModuleId(id, buildDir)).sort()
}

async function readModule (nuxt: Nuxt, id: string) {
  if (isPrivateModuleId(id, resolve(nuxt.options.buildDir))) {
    return
  }
  if (Object.hasOwn(nuxt.vfs, id)) {
    return nuxt.vfs[id]
  }
  for (const source of nuxt._vfsSources || []) {
    const content = await source.read(id)
    if (content !== undefined) {
      return content
    }
  }
}

async function listFiles (dir: string, prefix = ''): Promise<string[]> {
  const files: string[] = []
  for (const entry of await readdir(dir, { withFileTypes: true }).catch(() => [])) {
    const path = prefix + entry.name
    const lowerName = entry.name.toLowerCase()
    if (entry.isDirectory()) {
      if (!(prefix === '' && (UNLISTED_DIRS.has(lowerName) || PRIVATE_DIRS.has(lowerName)))) {
        files.push(...await listFiles(join(dir, entry.name), path + '/'))
      }
    } else if (entry.isFile() && !isPrivatePath(path) && !(prefix === '' && UNLISTED_FILES.has(lowerName))) {
      files.push(path)
    }
  }
  return files
}

let coreTemplateFilenames: Promise<Set<string | undefined>> | undefined

function getCoreTemplateFilenames () {
  // `app.ts` and `templates.ts` import each other, so load `app.ts` first
  return coreTemplateFilenames ??= import('./app.ts')
    .then(() => import('./templates.ts'))
    .then(templates => new Set(Object.values(templates).map(template => template.filename)))
}

function describeTemplateSource (template: NuxtTemplate | undefined, rootDir: string, coreTemplates: Set<string | undefined>) {
  if (!template) {
    return
  }
  if (!template._path) {
    return coreTemplates.has(template.filename) ? 'nuxt' : undefined
  }
  return parseNodeModulePath(template._path).name || relative(rootDir, template._path)
}

async function listBuildDir (nuxt: Nuxt): Promise<BuildDirEntry[]> {
  const [coreTemplates, diskFiles] = await Promise.all([
    getCoreTemplateFilenames(),
    listFiles(nuxt.options.buildDir),
  ])
  const templates = new Map<string, NuxtTemplate>()
  for (const template of nuxt.apps.default?.templates || []) {
    if (template.filename && !templates.has(template.filename)) {
      templates.set(template.filename, template)
    }
  }
  const describe = (path: string) => describeTemplateSource(templates.get(path), nuxt.options.rootDir, coreTemplates)

  const entries = new Map<string, BuildDirEntry>()
  for (const id in nuxt.vfs) {
    if (id.startsWith('#build/')) {
      const path = id.slice('#build/'.length)
      if (!isPrivatePath(path)) {
        entries.set(path, { path, virtual: true, source: describe(path) })
      }
    }
  }
  // templates written to disk are in both, and listed as on disk
  for (const path of diskFiles) {
    entries.set(path, { path, virtual: false, source: describe(path) })
  }
  const files = [...entries.values()].sort((a, b) => a.path.localeCompare(b.path))
  const modules = listModuleIds(nuxt).map(id => ({ path: ID_PREFIX + encodeURIComponent(id), virtual: true }))
  return [...files, ...modules]
}

async function readBuildDir (nuxt: Nuxt, path: string): Promise<(BuildDirEntry & { content: string }) | undefined> {
  const buildDir = resolve(nuxt.options.buildDir)
  const file = resolve(buildDir, path)
  if (file === buildDir || !isWithinDir(file, buildDir)) {
    return
  }
  const relPath = relative(buildDir, file)
  if (isPrivatePath(relPath)) {
    return
  }

  const virtualKey = '#build/' + relPath
  const virtualContent = Object.hasOwn(nuxt.vfs, virtualKey) ? nuxt.vfs[virtualKey] : undefined
  let onDisk = false
  let diskContent: string | undefined

  const [canonicalBuildDir, canonicalFile] = await Promise.all([
    realpath(buildDir).then(normalize).catch(() => undefined),
    realpath(file).then(normalize).catch(() => undefined),
  ])
  if (canonicalFile) {
    if (!canonicalBuildDir || canonicalFile === canonicalBuildDir || !isWithinDir(canonicalFile, canonicalBuildDir) || isPrivatePath(relative(canonicalBuildDir, canonicalFile))) {
      return
    }
    if (virtualContent !== undefined) {
      onDisk = await stat(canonicalFile).then(s => s.isFile(), () => false)
    } else {
      diskContent = await readFile(canonicalFile, 'utf8').catch(() => undefined)
      onDisk = diskContent !== undefined
    }
  }

  const content = virtualContent ?? diskContent
  if (content === undefined) {
    return
  }
  const coreTemplates = await getCoreTemplateFilenames()
  const template = nuxt.apps.default?.templates.find(t => t.filename === relPath)
  return {
    path: relPath,
    virtual: !onDisk,
    source: describeTemplateSource(template, nuxt.options.rootDir, coreTemplates),
    content,
  }
}

function renderListing (nuxt: Nuxt, dir: string, entries: BuildDirEntry[]) {
  const virtual = new Map<string, string[]>()
  const onDisk: string[] = []
  const modules: string[] = []
  for (const entry of entries) {
    if (entry.path.startsWith(ID_PREFIX)) {
      modules.push(decodeURIComponent(entry.path.slice(ID_PREFIX.length)))
    } else if (entry.virtual) {
      const source = entry.source || 'unknown'
      const group = virtual.get(source)
      if (group) {
        group.push(entry.path)
      } else {
        virtual.set(source, [entry.path])
      }
    } else {
      onDisk.push(entry.path)
    }
  }

  const lines = dir
    ? [`# \`${BUILD_DIR_URL}${dir}\``, '', `Paths are relative to \`${BUILD_DIR_URL}\`.`, '']
    : [
        `# \`${relative(nuxt.options.rootDir, nuxt.options.buildDir) || '.'}\` (Nuxt ${nuxt._version} build directory, generated: do not edit)`,
        '',
        'Edit `nuxt.config`, app or server sources, or module options instead, then run `nuxt prepare` to regenerate it. Most files exist only in memory and are imported as `#build/<path>`: a virtual file missing from disk is expected, do not create it.',
        '',
        'Append a path to this URL to read a file (`routes.mjs` is `#build/routes.mjs`), or a directory with a trailing `/`. Send `accept: application/json` for JSON.',
        '',
      ]
  const sources = [...virtual.keys()].sort((a, b) => Number(b === 'nuxt') - Number(a === 'nuxt') || a.localeCompare(b))
  if (sources.length) {
    lines.push('## In memory only, by what adds them', '', ...sources.map(source => `- ${source}: ${virtual.get(source)!.join(', ')}`), '')
  }
  if (onDisk.length) {
    lines.push('## On disk', '', `- ${onDisk.join(', ')}`, '')
  }
  if (modules.length) {
    lines.push(`## Server modules (read at \`${ID_PREFIX}<URL-encoded id>\`)`, '', `- ${modules.join(', ')}`, '')
  }
  return lines.join('\n')
}

export async function handleBuildDirRequest (nuxt: Nuxt, pathname: string, accept?: string | null): Promise<BuildDirResponse | undefined> {
  if (!BUILD_DIR_PATH_RE.test(pathname)) {
    return
  }

  const json = !!accept?.includes('application/json')
  // some browsers download `text/markdown` rather than show it
  const markdownType = accept?.includes('text/html') ? TEXT_TYPE : 'text/markdown; charset=utf-8'
  const encodedPath = pathname.slice(BUILD_DIR_URL.length)

  if (encodedPath.startsWith(ID_PREFIX) && encodedPath !== ID_PREFIX) {
    let id: string
    try {
      id = decodeURIComponent(encodedPath.slice(ID_PREFIX.length))
    } catch {
      return { status: 400, type: TEXT_TYPE, body: 'Malformed path.\n' }
    }
    const content = await readModule(nuxt, id)
    if (content === undefined) {
      return { status: 404, type: markdownType, body: `\`${BUILD_DIR_URL}${encodedPath}\` was not found. \`${BUILD_DIR_URL}\` lists every file.\n` }
    }
    const entry: BuildDirEntry & { content: string } = { path: encodedPath, virtual: true, content }
    return json
      ? { status: 200, type: 'application/json', body: JSON.stringify(entry) }
      : { status: 200, type: TEXT_TYPE, body: content }
  }

  let path: string
  try {
    path = decodeURIComponent(encodedPath)
  } catch {
    return { status: 400, type: TEXT_TYPE, body: 'Malformed path.\n' }
  }

  if (path && !path.endsWith('/')) {
    const file = await readBuildDir(nuxt, path)
    if (file) {
      return json
        ? { status: 200, type: 'application/json', body: JSON.stringify(file) }
        : { status: 200, type: TEXT_TYPE, body: file.content }
    }
  }

  const dir = path && withTrailingSlash(path)
  const entries = (await listBuildDir(nuxt)).filter(entry => !dir || isWithinDir(entry.path, dir))
  if (!entries.length) {
    return { status: 404, type: markdownType, body: `\`${BUILD_DIR_URL}${path}\` was not found. \`${BUILD_DIR_URL}\` lists every file.\n` }
  }
  return json
    ? { status: 200, type: 'application/json', body: JSON.stringify({ path: dir, entries }) }
    : { status: 200, type: markdownType, body: renderListing(nuxt, dir, entries) }
}

const RESPONSE_HEADERS = {
  // the contents must not be readable from another page, even through a `<script>` tag
  'x-content-type-options': 'nosniff',
  'cache-control': 'no-store',
}

/**
 * Handles requests for the build directory as a portable dev server handler.
 *
 * Requires both a loopback peer address and a local allowed-host request so neither
 * non-loopback clients nor DNS-rebinding pages can read local build state.
 */
export function createBuildDirHandler (nuxt: Nuxt): (event: RequestEvent) => Promise<Response> {
  const isTrustedRequest = createLocalDevGuard(nuxt)
  return async (event) => {
    if (!isTrustedRequest(event)) {
      return new Response('Forbidden', { status: 403, headers: { ...RESPONSE_HEADERS, 'content-type': TEXT_TYPE } })
    }
    if (event.req.method !== 'GET' && event.req.method !== 'HEAD') {
      return new Response('Method Not Allowed', { status: 405, headers: { ...RESPONSE_HEADERS, 'allow': 'GET, HEAD', 'content-type': TEXT_TYPE } })
    }
    const response = await handleBuildDirRequest(nuxt, event.url.pathname, event.req.headers.get('accept')) ?? { status: 404, type: TEXT_TYPE, body: '' }
    return new Response(event.req.method === 'HEAD' ? null : response.body, {
      status: response.status,
      headers: { ...RESPONSE_HEADERS, 'content-type': response.type },
    })
  }
}

/** Serve the build directory at `/.nuxt/` from the dev server. */
export function serveBuildDir (nuxt: Nuxt): void {
  addDevServerHandler({ route: `${BUILD_DIR_URL}**`, handler: { nuxt: createBuildDirHandler(nuxt) } })
}
