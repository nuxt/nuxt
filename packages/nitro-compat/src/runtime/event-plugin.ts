import { definePlugin, fetch as nitroFetch } from 'nitro'
import { createFetch } from 'ofetch'
import type { H3Event } from 'nitro/h3'
import { baseURL } from '#internal/nuxt/paths'

import { decorateLegacyEvent } from './decorate.ts'
import { observeLegacyHooks } from './hook-registry.ts'
import './import-meta.ts'

/** Give every routed event the Nitro v2 shape module code expects. */
export default definePlugin((nitroApp) => {
  observeLegacyHooks(nitroApp.hooks)

  // v2 seeded `globalThis.$fetch` when the server started; v3 leaves it to the app entry,
  // which a request that renders no page never loads
  // TODO(ofetch): pass `defaults: { baseURL: baseURL() }` once https://github.com/unjs/ofetch/pull/676 ships
  globalThis.$fetch ||= createFetch({
    fetch: ((input: RequestInfo | URL, init?: RequestInit & { baseURL?: string }, ...rest: unknown[]) => (nitroFetch as (...args: unknown[]) => Promise<Response>)(
      typeof input === 'string' && init?.baseURL === undefined ? withBase(input, baseURL()) : input,
      init,
      ...rest,
    )) as typeof globalThis.fetch,
  }) as typeof globalThis.$fetch

  nitroApp.hooks?.hook('request', (httpEvent) => {
    decorateLegacyEvent(httpEvent as H3Event, nitroApp)
  })
})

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
