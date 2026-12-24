import { defineNuxtModule, setGlobalHead } from '@nuxt/kit'

export default defineNuxtModule({
  setup () {
    setGlobalHead({
      script: [
        { innerHTML: 'window.__serverHeadRuns = (window.__serverHeadRuns || 0) + 1' },
        { type: 'module', innerHTML: 'window.__serverHeadModuleRuns = (window.__serverHeadModuleRuns || 0) + 1' },
      ],
    }, { mode: 'server' })
  },
})
