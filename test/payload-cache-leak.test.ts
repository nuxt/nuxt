import { describe, expect, it } from 'vitest'
import { fetch } from '@nuxt/test-utils/e2e'

import { isDev, isRenderingJson, runsOncePerEnvInMatrix } from './matrix'
import { setupFixture } from './utils'

// Regression coverage: a runtime payload cache keyed by path only would replay one
// principal's `/_payload.json` to other users before middleware/guards ran. Two rule
// shapes are covered: a `cache` route with `varies` + middleware (cross-user), and an
// `isr` route with `appMiddleware` (unauthenticated).

const USER_A = 'userA'
const USER_B = 'userB'
const MARKER_A = `MARKER-${USER_A}`
const MARKER_B = `MARKER-${USER_B}`

const payloadFile = isRenderingJson ? '_payload.json' : '_payload.js'

// Only exercise this once per environment (dev + built); the leak is builder-independent.
await setupFixture('payload-cache-leak', runsOncePerEnvInMatrix, {
  nuxtConfig: {
    hooks: {
      'modules:done' () {
        if (!isDev) {
          process.env.NODE_ENV = 'production'
        }
      },
    },
  },
})

async function get (path: string, headers?: Record<string, string>) {
  const res = await fetch(path, headers ? { headers } : undefined)
  return { status: res.status, text: await res.text() }
}

const cookie = (user: string) => ({ cookie: `session=${user}` })

describe.skipIf(!runsOncePerEnvInMatrix)('payload cache cross-user / unauthenticated disclosure (GHSA-wm8w-6qjm-cv43)', () => {
  it('does not serve a protected payload to an unauthenticated request before any warm', async () => {
    const res = await get(`/protected/cache-cookie/${payloadFile}`)
    expect(res.text).not.toContain(MARKER_A)
    expect(res.text).not.toContain(MARKER_B)
    expect(res.text).not.toContain('secret-for-')
  })

  describe('cache + cache.varies:[cookie] + named middleware', () => {
    const page = '/protected/cache-cookie'

    it('warms as user A', async () => {
      const res = await get(page, cookie(USER_A))
      expect(res.status).toBe(200)
      expect(res.text).toContain(MARKER_A)
    })

    it('never returns user A payload to user B, and re-renders B their own payload', async () => {
      const res = await get(`${page}/${payloadFile}`, cookie(USER_B))
      expect(res.text).not.toContain(MARKER_A)
      expect(res.text).not.toContain('secret-for-userA')
      expect(res.text).toContain(MARKER_B)
    })

    it('serves user B only their own data over HTML and payload', async () => {
      const html = await get(page, cookie(USER_B))
      expect(html.text).toContain(MARKER_B)
      expect(html.text).not.toContain(MARKER_A)
    })
  })

  describe('isr + routeRules.appMiddleware', () => {
    const page = '/protected/isr-appmw'

    it('warms as user A', async () => {
      const res = await get(page, cookie(USER_A))
      expect(res.status).toBe(200)
      expect(res.text).toContain(MARKER_A)
    })

    it('never returns user A payload to an unauthenticated request', async () => {
      const res = await get(`${page}/${payloadFile}`)
      expect(res.text).not.toContain(MARKER_A)
      expect(res.text).not.toContain('secret-for-userA')
    })
  })
})

describe.skipIf(!runsOncePerEnvInMatrix)('a session read by middleware and by a cached route', () => {
  async function login (user: string) {
    const res = await fetch(`/api/sessions/login?user=${user}`)
    return { cookie: res.headers.getSetCookie().find(c => c.startsWith('nuxt-session='))!.split(';')[0]! }
  }

  it('does not serve the session of one visitor to another', async () => {
    const [userA, userB] = [await login(USER_A), await login(USER_B)]
    expect(JSON.parse((await get('/api/sessions/live', userA)).text)).toEqual({ user: USER_A })

    for (const headers of [userA, userB, undefined]) {
      const res = await get('/api/sessions/cached', headers)
      expect(res.status).toBe(200)
      expect(JSON.parse(res.text)).toEqual({})
    }
  })
})

describe.skipIf(!runsOncePerEnvInMatrix)('cache: false below a wildcard swr rule', () => {
  it.each(['/shared/account', '/shared/Account'])('does not cache %s for the next visitor', async (page) => {
    const warm = await get(page, cookie(USER_A))
    expect(warm.status).toBe(200)
    expect(warm.text).toContain(MARKER_A)

    const res = await get(page)
    expect(res.status).toBe(200)
    expect(res.text).not.toContain(MARKER_A)
  })
})
