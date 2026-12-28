import { expect, fixtureDir, test } from './test-utils'

test.use({
  nuxt: {
    rootDir: fixtureDir('suspense'),
  },
})

test.describe('CSP disabled by default', () => {
  test('emits no CSP header when csp is disabled', async ({ fetch }) => {
    const res = await fetch('/')
    expect(res.headers.get('content-security-policy')).toBeNull()
    expect(res.headers.get('content-security-policy-report-only')).toBeNull()
  })
})
