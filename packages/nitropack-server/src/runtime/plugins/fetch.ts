import { createFetch } from 'ofetch'
import type { NitroApp } from 'nitropack/types'

import { useRuntimeConfig } from '../runtime-config'
import { getServedBaseURL } from '../utils/base-url'

export default (nitroApp: NitroApp): void => {
  const baseURL = getServedBaseURL(useRuntimeConfig())
  // TODO(ofetch): pass `defaults: { baseURL }` once https://github.com/unjs/ofetch/pull/676 ships
  globalThis.$fetch = createFetch({
    fetch: (input: RequestInfo | URL, init?: RequestInit & { baseURL?: string }, parent?: Record<string, unknown> | { req?: Request, context?: Record<string, unknown> }) => {
      const request = typeof input === 'string' && init?.baseURL === undefined ? withBase(input, baseURL) : input
      // an app's `fetch` passes the request it comes from along with the context to seed
      const context = parent && 'req' in parent && parent.req instanceof Request ? parent.context : parent
      return nitroApp.localFetch(request as string, context ? { ...init, context } : init)
    },
  }) as unknown as typeof globalThis.$fetch
}

const BASE_ORIGIN = 'http://nuxt.invalid'

// TODO(ofetch): remove once https://github.com/unjs/ofetch/pull/676 ships
function withBase (input: string, base: string): string {
  const normalized = base.replace(/\/+$/, '')
  if (!normalized) {
    return input
  }
  try {
    if (URL.canParse?.(input) || new URL(input, BASE_ORIGIN).origin !== BASE_ORIGIN) {
      return input
    }
  } catch {
    return input
  }
  if (input.startsWith(normalized)) {
    const next = input[normalized.length]
    if (!next || next === '/' || next === '?' || next === '#') {
      return input
    }
  }
  if (!input || input === '/') {
    return normalized
  }
  return input[0] === '/' ? `${normalized}${input}` : `${normalized}/${input}`
}
