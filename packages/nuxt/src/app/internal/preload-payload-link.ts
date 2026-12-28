import { defineLink } from '@unhead/vue'
import { useHead } from '../composables/head'

export function preloadPayloadLink (payloadURL: string, rel: 'preload' | 'prefetch'): void {
  const link = defineLink({ rel, as: 'fetch', crossorigin: 'anonymous', href: payloadURL })
  useHead({ link: [link] })
}
