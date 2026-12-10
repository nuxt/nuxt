import { useServerHooks } from 'nuxt/server'

export default () => {
  useServerHooks().hook('render:html', (html, { event }) => {
    if (event.url.searchParams.has('render-document')) {
      html.body.push('<p class="user-marker"></p>')
    }
  })
}
