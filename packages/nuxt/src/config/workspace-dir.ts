import { existsSync, readFileSync } from 'node:fs'
import { dirname, join } from 'pathe'

const JSONC_COMMENT_RE = /("(?:\\.|[^"\\])*")|\/\/[^\n]*|\/\*[\s\S]*?\*\//g
const JSONC_TRAILING_COMMA_RE = /("(?:\\.|[^"\\])*")|,(\s*[}\]])/g

function readText (path: string): string {
  try {
    return readFileSync(path, 'utf8')
  } catch {
    return ''
  }
}

/** A workspace field only declares a workspace when it lists members; `[]` declares none. */
function hasWorkspaceMembers (workspaces: unknown): boolean {
  if (Array.isArray(workspaces)) { return workspaces.length > 0 }
  if (!workspaces || typeof workspaces !== 'object') { return false }
  const { packages } = workspaces as { packages?: unknown }
  return Array.isArray(packages) && packages.length > 0
}

function declaresDenoWorkspace (contents: string): boolean {
  const json = contents
    .replace(JSONC_COMMENT_RE, (_, string = '') => string)
    .replace(JSONC_TRAILING_COMMA_RE, (_, string, close) => string ?? close)
  try {
    return hasWorkspaceMembers(JSON.parse(json)?.workspace)
  } catch {
    return false
  }
}

function declaresPnpmPackages (contents: string): boolean {
  const lines = contents.split('\n')
  for (const [index, line] of lines.entries()) {
    const colon = line.indexOf(':')
    if (colon <= 0 || line.slice(0, colon).trimEnd() !== 'packages') { continue }

    const block = [line.slice(colon + 1)]
    for (const next of lines.slice(index + 1)) {
      if (next.trim() && !/^[\s-]/.test(next)) { break }
      block.push(next)
    }
    const value = block
      .map(entry => entry.replace(/(?:^|\s)#.*$/, ''))
      .join('\n')
      .replace(/(?:^|\s)[&!]\S*/g, ' ')
      .trim()

    if (value.startsWith('-')) { return true }
    return value.startsWith('[') && /[^\s,[\]]/.test(value)
  }
  return false
}

/** Workspace files, with the check a file has to pass to declare a workspace. */
const WORKSPACE_FILES: Array<[file: string, declaresWorkspace?: (contents: string) => boolean]> = [
  ['pnpm-workspace.yaml', declaresPnpmPackages],
  ['lerna.json'],
  ['turbo.json'],
  ['rush.json'],
  ['deno.json', declaresDenoWorkspace],
  ['deno.jsonc', declaresDenoWorkspace],
]

function declaresWorkspace (dir: string): boolean {
  for (const [file, declaresWorkspace] of WORKSPACE_FILES) {
    const path = join(dir, file)
    if (!existsSync(path)) { continue }
    if (!declaresWorkspace || declaresWorkspace(readText(path))) {
      return true
    }
  }
  return false
}

/** Whether `dir` is the root of a git repository, worktree or submodule. */
function isGitRoot (dir: string): boolean {
  if (existsSync(join(dir, '.git/config'))) { return true }
  const gitFile = join(dir, '.git')
  return existsSync(gitFile) && readText(gitFile).startsWith('gitdir:')
}

function declaresPackageWorkspaces (path: string): boolean {
  try {
    return hasWorkspaceMembers(JSON.parse(readFileSync(path, 'utf8'))?.workspaces)
  } catch {
    return false
  }
}

/**
 * Resolve the workspace directory of a project: the furthest directory with a file declaring a
 * workspace, the closest git repository, or the closest `package.json` declaring `workspaces`,
 * in that order. Falls back to `rootDir`.
 */
export function findWorkspaceDir (rootDir: string): string {
  const dirs: string[] = []
  for (let dir = rootDir; ; dir = dirname(dir)) {
    dirs.push(dir)
    if (dirname(dir) === dir) { break }
  }

  for (const dir of [...dirs].reverse()) {
    if (declaresWorkspace(dir)) { return dir }
  }

  for (const dir of dirs) {
    if (isGitRoot(dir)) { return dir }
  }

  for (const dir of dirs) {
    const path = join(dir, 'package.json')
    if (existsSync(path) && declaresPackageWorkspaces(path)) { return dir }
  }
  return rootDir
}
