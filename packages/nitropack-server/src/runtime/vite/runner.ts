import { ESModulesEvaluator, ModuleRunner } from 'vite/module-runner'
import type { EvaluatedModuleNode } from 'vite/module-runner'

import { consola } from 'consola'
import { parseInlineSourceMap } from 'my-bad'
import type { RawSourceMap } from 'my-bad'
import { generatedPosition, originalPosition, resolveSource, traceMapFor as traceMap } from 'nuxt/internal/dev-error/sourcemap'
import type { SourcePosition, TraceMap } from 'nuxt/internal/dev-error/sourcemap'
import { viteDevFetch } from './client.ts'
import { AsyncResource } from 'node:async_hooks'
import { findSourceMap } from 'node:module'
import process from 'node:process'
import { fileURLToPath } from 'node:url'

const evaluator = new ESModulesEvaluator()
const runner: ModuleRunner = createRunner()

// stacks raised in a transformed module arrive mapped, rather than being rewritten later
Error.prepareStackTrace = prepareStackTrace

/** Transformed code of a module as it was evaluated, if the runner still holds it. */
export function getCode (file: string): string | undefined {
  return codeOf(moduleFor(file))
}

function codeOf (mod: EvaluatedModuleNode | undefined): string | undefined {
  return mod?.meta && 'code' in mod.meta ? mod.meta.code : undefined
}

/** The runner's entry for `file`, without creating one for a file it never evaluated. */
function moduleFor (file: string): EvaluatedModuleNode | undefined {
  const id = decodeSourceURL(file.replaceAll('\\', '/'))
  const byId = runner.evaluatedModules.getModuleById(id)
  if (byId) {
    return byId
  }
  for (const mod of runner.evaluatedModules.getModulesByFile(id) || []) {
    return mod
  }
  return undefined
}

const PERCENT_ENCODED_RE = /(?:%[0-9a-f]{2})+/gi
const WHITESPACE_ONLY_RE = /^\s+$/

/** A module id as it was before vite percent-encoded its whitespace for a `sourceURL` comment. */
function decodeSourceURL (url: string): string {
  return url.replace(PERCENT_ENCODED_RE, (match) => {
    try {
      const decoded = decodeURIComponent(match)
      return WHITESPACE_ONLY_RE.test(decoded) ? decoded : match
    } catch {
      return match
    }
  })
}

/**
 * Logs how many modules were evaluated again for a render. Bound to the context the runner
 * is created in, at startup, so the line stays out of the logs forwarded to the browser for
 * the request.
 */
export const logHmrUpdate: (count: number, time: number) => void = AsyncResource.bind((count: number, time: number) => {
  consola.success(`Vite server hmr ${count} files`, time ? `in ${time}ms` : '')
})

/**
 * Marks the modules named by `ids`, and every module importing them, for evaluation on
 * their next import. An id is a module id or a file path.
 */
export function invalidateDepTree (ids: Iterable<string>): Set<string> {
  const invalidated = new Set<string>()
  const visit = (mod: EvaluatedModuleNode) => {
    if (invalidated.has(mod.id)) {
      return
    }
    invalidated.add(mod.id)
    const importers = [...mod.importers]
    runner.evaluatedModules.invalidateModule(mod)
    for (const importer of importers) {
      const importerMod = runner.evaluatedModules.getModuleById(importer)
      if (importerMod) {
        visit(importerMod)
      }
    }
  }
  for (const id of ids) {
    const byId = runner.evaluatedModules.getModuleById(id)
    if (byId) {
      visit(byId)
    }
    for (const mod of runner.evaluatedModules.getModulesByFile(id) || []) {
      visit(mod)
    }
  }
  return invalidated
}

const parsedMaps = new WeakMap<object, { code: string, map: RawSourceMap | undefined }>()

/** The inline map of the code the runner holds for `file`, parsed once for each evaluation. */
function sourceMapFor (file: string): RawSourceMap | undefined {
  try {
    const cache = moduleFor(file)
    const code = codeOf(cache)
    if (!cache || !code) {
      return undefined
    }
    let parsed = parsedMaps.get(cache)
    if (parsed?.code !== code) {
      parsed = { code, map: parseInlineSourceMap(code) ?? undefined }
      parsedMaps.set(cache, parsed)
    }
    return parsed.map
  } catch {
    return undefined
  }
}

/** The map of `file` as the runner holds it now, so an edited module maps through its own map. */
function traceMapFor (file: string): TraceMap | undefined {
  const map = sourceMapFor(file)
  return map ? traceMap(map, file) : undefined
}

/** Source position a position in the transformed code came from, 1-based as in a stack. */
export function getOriginalPosition (file: string, line: number, column: number): SourcePosition | undefined {
  const trace = traceMapFor(file)
  return trace && originalPosition(trace, line, column)
}

/** Position in the transformed code a source position was mapped from, 1-based as in a stack. */
export function getCompiledPosition (file: string, line: number, column?: number): SourcePosition | undefined {
  const trace = traceMapFor(file)
  const source = trace && resolveSource(trace, file)
  const position = source ? generatedPosition(trace, source, line, column) : undefined
  // the inline map counts lines from the start of the function the evaluator wraps the code in
  return position && { file, ...position, line: position.line - evaluator.startOffset }
}

/**
 * Source position Node's own source map support gives a frame. Node does not apply it
 * while `Error.prepareStackTrace` is replaced.
 */
function getNodeOriginalPosition (file: string, line: number, column: number): SourcePosition | undefined {
  if (!process.sourceMapsEnabled) {
    return undefined
  }
  try {
    const origin = findSourceMap(file)?.findOrigin(line, column)
    if (!origin || !('fileName' in origin)) {
      return undefined
    }
    return {
      file: origin.fileName.startsWith('file://') ? fileURLToPath(origin.fileName) : origin.fileName,
      line: origin.lineNumber,
      column: origin.columnNumber,
    }
  } catch {
    return undefined
  }
}

/**
 * Formats a stack as V8 does, with the position of each frame in a transformed module
 * replaced by the source position its current map gives it, or else by the one Node's own
 * source map support gives it.
 */
export function prepareStackTrace (error: Error, callSites: NodeJS.CallSite[]): string {
  const frames = callSites.map((callSite) => {
    const text = `    at ${callSite.toString()}`
    // code the evaluator runs has no script name, only the `sourceURL` vite appends to it
    const name = callSite.getFileName() || callSite.getScriptNameOrSourceURL() || ''
    const file = callSite.getFileName() || decodeSourceURL(name)
    const line = callSite.getLineNumber()
    const column = callSite.getColumnNumber()
    if (!file || line === null || column === null) {
      return text
    }
    const mapped = getOriginalPosition(file, line, column) ?? getNodeOriginalPosition(file, line, column)
    return mapped ? withLocation(text, name, line, column, mapped) : text
  })
  return [headerOf(error), ...frames].join('\n')
}

/**
 * `text` with the location of its frame replaced by `mapped`. The location is found by its
 * `:line:column` suffix, preceded by the file name the call site reports. A call site may
 * spell the name differently in its text, so the location otherwise starts after the last
 * ` (` before the suffix.
 */
function withLocation (text: string, name: string, line: number, column: number, mapped: SourcePosition): string {
  const position = `:${line}:${column}`
  const index = text.lastIndexOf(position)
  if (index === -1) {
    return text
  }
  const open = text.lastIndexOf(' (', index)
  const start = name && text.slice(index - name.length, index) === name
    ? index - name.length
    : open === -1 ? text.indexOf(' at ') + ' at '.length : open + ' ('.length
  return start < index
    ? `${text.slice(0, start)}${mapped.file}:${mapped.line}:${mapped.column}${text.slice(index + position.length)}`
    : text
}

function headerOf (error: Error): string {
  try {
    const name = error.name === undefined ? 'Error' : String(error.name)
    const message = error.message === undefined ? '' : String(error.message)
    return !message ? name : !name ? message : `${name}: ${message}`
  } catch {
    return 'Error'
  }
}

function createRunner () {
  return new ModuleRunner({
    hmr: false,
    sourcemapInterceptor: false,
    transport: {
      // rejecting, rather than resolving with `{ error }`, keeps the error as it was built
      async invoke (payload) {
        const { name, data } = (payload as { data: { name: string, data: unknown[] } }).data
        if (name !== 'fetchModule') {
          return viteDevFetch.invoke(payload)
        }
        const [id, importer, options] = data as Parameters<typeof viteDevFetch.fetchModule>
        return { result: await fetchModule(id, importer, options) }
      },
    },
  }, evaluator)
}

function fetchModule (...args: Parameters<typeof viteDevFetch.fetchModule>) {
  const id = args[0]
  return viteDevFetch.fetchModule(...args).catch((err) => {
    const errorData = err?.data
    if (!errorData) {
      throw err
    }
    let built: Error
    try {
      built = buildViteError(errorData, id)
    } catch (buildErr) {
      consola.warn('Internal nuxt error while formatting Vite error. Please report this!', buildErr)
      const message = `[vite] [TransformError] ${errorData?.message || '-'}`
      consola.error(message, errorData)
      built = Object.assign(new Error(message), {
        statusText: 'Vite Error',
        statusMessage: 'Vite Error',
        stack: `${message}\nat ${id}\n` + (errorData?.stack || ''),
      })
    }
    throw built
  })
}

export interface ViteErrorLocation {
  file?: string
  line?: number
  column?: number
}

export interface ViteErrorData {
  code?: string
  /** The compiler's own error name, when it has one. */
  name?: string
  id?: string
  message?: string
  stack?: string
  frame?: string
  loc?: ViteErrorLocation
  plugin?: string
  pluginCode?: string
}

/** `[plugin]` or `[scope/plugin]`, as vite and its plugins prefix a message. */
const PLUGIN_PREFIX_RE = /^\[@?[\w.\-/:]+\]\s*/

/** `path/to/file.vue:1:2 `, as a compiler repeats a position it also attaches to the error. */
const MESSAGE_PREFIX_POSITION_RE = /^\S+:\d+(?::\d+)?\s+/

/** Error thrown when Vite fails to transform an SSR module. */
export interface ViteError extends Error {
  code?: string
  frame?: string
  id?: string
  loc?: ViteErrorLocation
  plugin?: string
  pluginCode?: string
}

export function buildViteError (errorData: ViteErrorData, id: string): ViteError {
  const file = (errorData.loc?.file || errorData.id || id || '').replace(process.cwd(), '.')

  // vite and compilers such as @vue/compiler-sfc prefix a message with `[scope/plugin]` and
  // the position, and append a code frame after a blank line; the report draws both from `loc`
  const rawMessage: string = errorData.message || ''
  const [headRaw, ...frameTail] = rawMessage.split(/\r?\n\s*\n/)
  const head = ((headRaw || '').split(/\r?\n/)[0] ?? '').replace(PLUGIN_PREFIX_RE, '')
  // the position is only dropped from the message when `loc` already carries it
  const reason = (errorData.loc?.line === undefined ? head : head.replace(MESSAGE_PREFIX_POSITION_RE, '')).trim()
  const messageFrame = frameTail.length ? frameTail.join('\n\n').trim() : ''

  const located = errorData.loc?.line !== undefined || reason.includes(file)
  const message = reason ? (located ? reason : `${reason} (${file})`) : (rawMessage || file)

  const error = Object.assign(new Error(message), {
    name: errorData.name || 'ViteError',
    statusText: 'Vite Error',
    statusMessage: 'Vite Error',
    code: errorData.code,
    frame: errorData.frame || messageFrame || undefined,
    id: errorData.id || id,
    ...errorData.loc && { loc: errorData.loc },
    ...errorData.plugin && { plugin: errorData.plugin },
    ...errorData.pluginCode && { pluginCode: errorData.pluginCode },
  }) satisfies ViteError

  // the stack of the compiler that failed, rather than of this runner
  if (errorData.stack) {
    error.stack = errorData.stack
  }

  return error
}

export default runner
