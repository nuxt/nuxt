import type { ObjectPlugin, Plugin } from '../nuxt'
import { defineNuxtPlugin } from '../nuxt'

const plugin: Plugin & ObjectPlugin = defineNuxtPlugin({
  name: 'nuxt:warn',
  setup(nuxtApp) {
    nuxtApp.vueApp.config.warnHandler ??= (msg, _instance, trace) => {
      console.warn(`[Vue warn]: ${msg}`, trace)
    }
  }
})

export default plugin
