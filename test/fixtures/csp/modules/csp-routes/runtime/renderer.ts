import type { RendererPlugin } from 'nuxt/server'

const failed = new Set<string>()

export default (({ hooks }) => {
  hooks.hook('render:html', (_html, { event }) => {
    const { headers } = event.res
    const { pathname, searchParams } = event.url
    if (pathname === '/client-nav') {
      const policy = headers.get('content-security-policy')!
      headers.set('content-security-policy', policy.replace('frame-ancestors \'none\'', 'frame-ancestors https://partner.example'))
    }
    if (pathname === '/untrusted' && searchParams.has('no-csp')) {
      headers.delete('content-security-policy')
    }
    const id = searchParams.get('fail')
    if (id && !failed.has(id)) {
      failed.add(id)
      throw new Error('late failure')
    }
  })
}) satisfies RendererPlugin
