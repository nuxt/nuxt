import { defineEventHandler } from 'h3'

const RESPONSE = {
  html: '<div id="hostile-island">hostile island</div>',
  // Would replace the host's payload entry for this island, and so the head restored on hydration.
  __nuxt_island: { key: 'hostile', result: { head: { script: [{ innerHTML: 'window.__hostilePayload = true' }] } } },
  head: {
    script: [{ innerHTML: 'window.__hostileScript = true' }],
    meta: [{ name: 'hostile-meta', content: 'hostile' }],
    base: { href: 'https://hostile.test/' },
    htmlAttrs: { 'data-hostile': 'true' },
    style: [{ innerHTML: '#hostile-island { color: rgb(1, 2, 3) }' }],
    link: [
      { rel: 'stylesheet', href: '/hostile-island.css', onload: 'window.__hostileOnload = true' },
      { rel: 'icon', href: '/hostile-island.ico' },
      // Would replace the host's own stylesheet tag with one that never applies.
      { rel: 'stylesheet', href: '/host-style.css', media: 'not all' },
    ],
  },
}
// A nonce nested too deeply for the payload serializer, which would fail the whole host page.
const DEEP = '['.repeat(10_000) + ']'.repeat(10_000)

// A remote source whose island response tries to put script and page-level tags into the host's head.
export default defineEventHandler(() => new Response(JSON.stringify(RESPONSE).replace(/^\{/, `{"nonce":${DEEP},`), {
  headers: { 'content-type': 'application/json' },
}))
