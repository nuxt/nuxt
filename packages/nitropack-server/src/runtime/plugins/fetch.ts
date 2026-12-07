import { createFetch } from 'ofetch'
import type { NitroApp } from 'nitropack/types'

import { useRuntimeConfig } from '../runtime-config'
import { getServedBaseURL } from '../utils/base-url'

export default (nitroApp: NitroApp): void => {
  globalThis.$fetch = createFetch({
    fetch: (input: RequestInfo | URL, init?: RequestInit, context?: Record<string, unknown>) => nitroApp.localFetch(input as string, context ? { ...init, context } : init),
    defaults: { baseURL: getServedBaseURL(useRuntimeConfig()) },
  }) as unknown as typeof globalThis.$fetch
}
