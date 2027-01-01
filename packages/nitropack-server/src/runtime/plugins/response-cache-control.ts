import type { NitroApp } from 'nitropack/types'

import { withSessionCacheControl } from '../utils/cache-control'

export default (nitroApp: NitroApp): void => {
  nitroApp.hooks.hook('beforeResponse', (event, response) => {
    const { body } = response
    const headers = body instanceof Response && withSessionCacheControl(event, body.headers)
    if (headers) {
      response.body = new Response(body.body, { status: body.status, statusText: body.statusText, headers })
    }
  })
}
