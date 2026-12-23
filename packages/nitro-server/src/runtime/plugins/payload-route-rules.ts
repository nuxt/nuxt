import { definePlugin } from 'nitro'
import { NUXT_NO_SSR } from 'nuxt/internal/renderer-config'
import { PAYLOAD_REQUESTS, resolvePayloadRequest } from 'nuxt/internal/renderer/payload-request'
import { setPayloadPageResolver } from '#nitro/virtual/routing'

import { withRouteRuleDefaults } from '#internal/nuxt/host'
import { withoutBaseURLPath } from '../utils/base'
import { matchRouteRules } from '../utils/route-rules'

export default definePlugin(() => {
  if (!PAYLOAD_REQUESTS) { return }
  setPayloadPageResolver((method: string, path: string) => {
    const route = withoutBaseURLPath(path)
    const payloadRequest = route === undefined ? undefined : resolvePayloadRequest(route, page => withRouteRuleDefaults(matchRouteRules(page, method)), NUXT_NO_SSR)
    return payloadRequest && path.slice(0, path.length - route!.length) + payloadRequest.route.replace(QUERY_RE, '')
  })
})

const QUERY_RE = /\?.*$/
