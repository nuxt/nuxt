export default defineNitroPlugin((nitroApp) => {
  nitroApp.hooks.hook('render:html', (_html, { event }) => {
    const marker = getHeader(event, 'x-render-event')
    if (!marker) {
      return
    }
    let nodeAliasThrows = false
    try {
      (event.res as unknown as { setHeader: (name: string, value: string) => void }).setHeader('x-node-alias', 'set')
    } catch {
      nodeAliasThrows = true
    }
    ;(event.res as unknown as { statusCode: number }).statusCode = 418
    setResponseHeader(event, 'x-render-event', JSON.stringify({
      marker,
      cookie: getCookie(event, 'render-event') ?? null,
      nodeURL: event.node.req.url,
      webHeader: event.req.headers.get('x-render-event'),
      nodeAliasThrows,
    }))
  })
})
