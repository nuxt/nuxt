// a plain function, which `defineHandler` from `nuxt/server` has no part in
export default () => new Response('ok', { headers: { 'cache-control': 'public, max-age=60' } })
