import { defineNuxtModule, setGlobalHead } from '@nuxt/kit'

export default defineNuxtModule({
  setup () {
    setGlobalHead({
      script: [
        { innerHTML: 'window.__serverHeadRuns = (window.__serverHeadRuns || 0) + 1' },
        { type: 'module', innerHTML: 'window.__serverHeadModuleRuns = (window.__serverHeadModuleRuns || 0) + 1' },
        { type: 'module', src: '/server-head.js' },
      ],
      link: [{ rel: 'stylesheet', href: '/server-head.css' }],
      meta: [{ property: 'og:image', content: '/server-head.png' }],
    }, { mode: 'server' })
  },
})
