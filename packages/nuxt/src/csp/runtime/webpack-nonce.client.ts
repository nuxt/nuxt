import { defineNuxtPlugin } from '#app/nuxt'
import { readCspNonceMeta } from './tags'

declare let __webpack_nonce__: string

const nonce = readCspNonceMeta()
if (nonce) {
  // eslint-disable-next-line @typescript-eslint/no-unused-vars
  __webpack_nonce__ = nonce
}

export default defineNuxtPlugin({
  name: 'nuxt:csp-webpack-nonce',
  enforce: 'pre',
  setup () {},
})
