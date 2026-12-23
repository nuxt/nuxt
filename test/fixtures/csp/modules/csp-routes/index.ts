import { addRendererPlugin, createResolver, defineNuxtModule } from '@nuxt/kit'

export default defineNuxtModule({
  setup () {
    addRendererPlugin(createResolver(import.meta.url).resolve('./runtime/renderer'))
  },
})
