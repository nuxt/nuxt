import { defineNuxtPlugin } from '#app/nuxt'

declare let __webpack_nonce__: string

if (typeof document !== 'undefined') {
  const meta = document.querySelector<HTMLMetaElement>('meta[property="csp-nonce"]')
  const nonce = meta?.nonce || meta?.getAttribute('nonce')
  if (nonce) {
    // eslint-disable-next-line @typescript-eslint/no-unused-vars
    __webpack_nonce__ = nonce
  }
}

export default defineNuxtPlugin({
  name: 'nuxt:csp-webpack-nonce',
  enforce: 'pre',
  setup () {},
})
