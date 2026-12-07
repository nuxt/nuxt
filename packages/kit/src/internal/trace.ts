import { captureStackTrace } from 'errx'

import { tryUseNuxt } from '../context.ts'

// kit's own files live under `dist/` in an install and `src/` in a workspace
const srcOrDistIndex = Math.max(import.meta.url.lastIndexOf('/dist/'), import.meta.url.lastIndexOf('/src/'))
const packageURL = srcOrDistIndex === -1 ? import.meta.url : import.meta.url.slice(0, srcOrDistIndex + 1)

export function getUserCaller () {
  if (!tryUseNuxt()?.options.dev) {
    return null
  }

  const { source, line, column } = captureStackTrace().find(entry => !entry.source.startsWith(packageURL)) ?? {}

  if (!source) {
    return null
  }

  return {
    source: source.replace(/^file:\/\//, ''),
    line,
    column,
  }
}

const warnings = new Set<string>()

export function warn (warning: string) {
  if (!warnings.has(warning)) {
    // eslint-disable-next-line no-restricted-syntax -- deduplicating passthrough; callers compose the message
    console.warn(warning)
    warnings.add(warning)
  }
}
