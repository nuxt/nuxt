import { createFetch } from 'ofetch'
import type { NitroApp } from 'nitropack/types'

import { useRuntimeConfig } from '../runtime-config'

export default (nitroApp: NitroApp): void => {
  globalThis.$fetch = createFetch({
    fetch: (input: RequestInfo | URL, init?: RequestInit, context?: Record<string, unknown>) => nitroApp.localFetch(input as string, context ? { ...init, context } : init),
    defaults: { baseURL: useRuntimeConfig().app.baseURL },
  }) as unknown as typeof globalThis.$fetch
}
