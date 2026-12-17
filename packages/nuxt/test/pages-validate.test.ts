import { describe, expect, it } from 'vitest'
import type { RouteLocationNormalized } from 'vue-router'
import type { NuxtError } from '#app/composables/error'
import type { PageMeta } from '../src/pages/runtime/composables'
import validate from '../src/pages/runtime/validate'

function run (validateFn: (route: RouteLocationNormalized) => unknown): Promise<NuxtError | undefined> {
  const to = {
    fullPath: '/secret',
    meta: { validate: validateFn as PageMeta['validate'] },
  } as unknown as RouteLocationNormalized

  return validate(to, {} as RouteLocationNormalized) as Promise<NuxtError | undefined>
}

describe('pages validate middleware', () => {
  it('lets the page render when the route validates', async () => {
    expect(await run(() => true)).toBeUndefined()
  })

  it('falls back to a 404 for a page that does not validate', async () => {
    const error = await run(() => false)

    expect(error?.status).toBe(404)
    expect(error?.statusText).toBe('Page Not Found: /secret')
  })

  it('falls back to a 404 when `validate` returns nothing', async () => {
    const error = await run(() => {})

    expect(error?.status).toBe(404)
    expect(error?.statusText).toBe('Page Not Found: /secret')
  })

  it('keeps the status text a page returns', async () => {
    const error = await run(() => ({ status: 401, statusText: 'Custom error message' }))

    expect(error?.status).toBe(401)
    expect(error?.statusText).toBe('Custom error message')
  })

  it('does not replace an empty status text with the default', async () => {
    const error = await run(() => ({ status: 403, statusText: '' }))

    expect(error?.status).toBe(403)
    expect(error?.statusText).toBeUndefined()
    expect(error?.message).toBe('HTTPError 403')
  })
})
