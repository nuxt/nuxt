import { createFetch } from 'ofetch'
import type { NitroApp } from 'nitropack/types'
import { withBase } from 'ufo'

import { useRuntimeConfig } from '../runtime-config'
import { getServedBaseURL } from '../utils/base-url'

export default (nitroApp: NitroApp): void => {
  const baseURL = getServedBaseURL(useRuntimeConfig())
  globalThis.$fetch = createFetch({
    // ofetch v2 prefixes absolute URLs with `defaults.baseURL` too
    fetch: (input: RequestInfo | URL, init?: RequestInit & { baseURL?: string }, context?: Record<string, unknown>) => {
      const request = typeof input === 'string' && !init?.baseURL ? withBase(input, baseURL) : input
      return nitroApp.localFetch(request as string, context ? { ...init, context } : init)
    },
  }) as unknown as typeof globalThis.$fetch
}
