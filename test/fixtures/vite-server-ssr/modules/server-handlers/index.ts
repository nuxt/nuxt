import { addServerHandler, createResolver, defineNuxtModule } from '@nuxt/kit'

export default defineNuxtModule({
  meta: { name: 'server-handlers' },
  setup () {
    const { resolve } = createResolver(import.meta.url)

    addServerHandler({ route: '/api/greeting', handler: { nuxt: resolve('./runtime/greeting') } })
    addServerHandler({ route: '/api/echo', handler: { nuxt: resolve('./runtime/echo.post') } })
    addServerHandler({ route: '/api/files/**', lazy: true, handler: { nuxt: resolve('./runtime/files') } })
  },
})
