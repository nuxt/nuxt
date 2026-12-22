import { defineLink } from '@unhead/vue'
import { useHead } from '../composables/head'

import { renderJsonPayloads } from '#build/nuxt.config.mjs'

export function preloadPayloadLink (payloadURL: string, rel: 'preload' | 'prefetch'): void {
  const link = renderJsonPayloads
    ? defineLink({ rel, as: 'fetch', crossorigin: 'anonymous', href: payloadURL })
    : { rel: 'modulepreload', crossorigin: '', href: payloadURL } as const
  useHead({ link: [link] })
}
