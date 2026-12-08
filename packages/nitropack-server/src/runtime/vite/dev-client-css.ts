import type { NitroApp } from 'nitropack/types'
import { viteDevFetch } from './client.ts'

export default (nitroApp: NitroApp): void => {
  nitroApp.hooks.hook('request', (event) => {
    event.context.nuxt ||= {}
    event.context.nuxt['~getDevClientCss'] = viteDevFetch.getCss
  })
}
