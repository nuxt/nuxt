import { readdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import process from 'node:process'
import { fileURLToPath } from 'node:url'

const DOCS_VERSION_RE = /^\d+\.x$/
const SEMVER_RE = /^\d+(?:\.\d+)*(?:\.x)?$/
const DISALLOWED_RE = /[^\p{L}\p{N}\p{M}\s$*_+~.()'"!\-:@]+/gu
const REGEX_META_RE = /[.*+?^${}()|[\]\\]/g

function escapeRegex (value) {
  return value.replace(REGEX_META_RE, '\\$&')
}

function refineUrlPart (name) {
  if (SEMVER_RE.test(name)) {
    return name
  }
  return name
    .replace(/^\d+\./, '')
    .replace(/^index(?:\.draft)?$/, '')
    .replace(/\.draft$/, '')
}

function slugifyPart (name) {
  return name
    .normalize()
    .replace(DISALLOWED_RE, '')
    .replace(/^[\s-]+|[\s-]+$/g, '')
    .replace(/[\s-]+/g, '-')
}

export function docsFileToUrlPath (file) {
  if (!file.startsWith('docs/') || !file.endsWith('.md')) {
    return null
  }
  const rel = file.slice('docs/'.length)
  if (rel === 'README.md') {
    return null
  }
  const stem = rel.slice(0, -'.md'.length)
  const rawSegments = stem.split('/')
  if (rawSegments.some(segment => segment.startsWith('.'))) {
    return null
  }
  const segments = []
  for (const raw of rawSegments) {
    const slug = slugifyPart(refineUrlPart(raw)).toLowerCase()
    if (slug === '.' || slug === '..') {
      return null
    }
    if (slug) {
      segments.push(slug)
    }
  }
  // Served by the separate `nuxt/cli` content instance on nuxt.com.
  if (segments[0] === 'api' && segments[1] === 'commands') {
    return null
  }
  return segments.join('/')
}

export function urlPathToRemapRule (urlPath, version) {
  if (!DOCS_VERSION_RE.test(version)) {
    throw new Error(`Invalid docs version: ${version}`)
  }
  const encodedPath = urlPath
    ? new URL(`https://nuxt.com/docs/${urlPath}`).pathname.slice('/docs/'.length)
    : ''
  const escapedVersion = escapeRegex(version)
  // Lychee evaluates `--include` with higher precedence than `exclude`, so local docs
  // pages are remapped before the version remap to an RFC 2606 `.invalid` host that
  // lychee always excludes before consulting `--include`.
  const pattern = encodedPath
    ? `^https://nuxt\\.com/docs/(?:${escapedVersion}/)?${escapeRegex(encodedPath)}/?(?:[?#].*)?$`
    : `^https://nuxt\\.com/docs(?:/${escapedVersion})?/?(?:[?#].*)?$`
  return `${pattern} https://local-docs.invalid/`
}

export function generatePrLycheeConfig ({ files, version }) {
  if (!DOCS_VERSION_RE.test(version)) {
    throw new Error(`Invalid docs version: ${version}`)
  }
  const urlPaths = new Set()
  for (const file of files) {
    const urlPath = docsFileToUrlPath(file)
    if (urlPath !== null) {
      urlPaths.add(urlPath)
    }
  }
  const remaps = [
    ...[...urlPaths].sort().map(urlPath => urlPathToRemapRule(urlPath, version)),
    `^https://nuxt\\.com/docs/([^0-9].*)$ https://nuxt.com/docs/${version}/$1`,
  ]
  return `remap = [\n${remaps.map(entry => `  ${JSON.stringify(entry)},`).join('\n')}\n]\n`
}

function walkDocsDir (dir, prefix, files) {
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const relPath = `${prefix}/${entry.name}`
    const fullPath = join(dir, entry.name)
    if (entry.isDirectory()) {
      walkDocsDir(fullPath, relPath, files)
    } else if (entry.isFile() && entry.name.endsWith('.md')) {
      files.push(relPath)
    }
  }
}

export function getDocsFiles (docsDir = 'docs') {
  const files = []
  walkDocsDir(docsDir, 'docs', files)
  return files.sort()
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const { DOCS_VERSION, LYCHEE_PR_CONFIG } = process.env
  if (!DOCS_VERSION || !LYCHEE_PR_CONFIG) {
    throw new Error('DOCS_VERSION and LYCHEE_PR_CONFIG are required')
  }
  const files = getDocsFiles()
  const config = generatePrLycheeConfig({ files, version: DOCS_VERSION })
  writeFileSync(LYCHEE_PR_CONFIG, config, 'utf8')
}
