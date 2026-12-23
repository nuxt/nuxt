import { getCurrentScope } from 'vue'

export default defineNuxtPlugin((nuxtApp) => {
  if (nuxtApp.ssrContext!.url.startsWith('/instance/shared-plugin')) {
    nuxtApp.payload.data.sync = { user: useRequestHeader('x-user'), scope: getCurrentScope() === nuxtApp._scope }
  }
})
