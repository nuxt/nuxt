import type { RendererPlugin } from 'nuxt/server'

export default (({ hooks }) => {
  hooks.hook('render:html', (html, { event }) => {
    const { headers } = event.res
    const { pathname, searchParams } = event.url
    if (pathname === '/client-nav') {
      const policy = headers.get('content-security-policy')!
      headers.set('content-security-policy', policy.replace('frame-ancestors \'none\'', 'frame-ancestors https://partner.example'))
    }
    if (pathname === '/untrusted' && searchParams.has('no-csp')) {
      headers.delete('content-security-policy')
    }
    if (searchParams.has('fail') && !html.body.join('').includes('error-page')) {
      throw new Error('late failure')
    }
  })
}) satisfies RendererPlugin
