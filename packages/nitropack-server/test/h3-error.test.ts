import { describe, expect, it } from 'vitest'
import { createError, isError } from 'h3'

import { toH3Error } from '../src/runtime/utils/error.ts'

class HTTPError extends Error {
  override name = 'HTTPError'
  constructor (message: string, readonly status: number, readonly statusText?: string, readonly data?: unknown, readonly headers?: Headers, readonly unhandled?: boolean) {
    super(message)
  }
}

describe('toH3Error', () => {
  it('converts an HTTP error the app raised to an h3 v1 error with its status, data and headers', () => {
    const headers = new Headers({ 'x-reason': 'missing' })
    const error = toH3Error(new HTTPError('Not here', 404, 'Page Not Found', { reason: 'missing' }, headers)) as ReturnType<typeof createError> & { status: number, headers: Headers }

    expect(isError(error)).toBe(true)
    expect(error).toMatchObject({ name: 'HTTPError', message: 'Not here', statusCode: 404, statusMessage: 'Page Not Found', status: 404, data: { reason: 'missing' } })
    expect(error.unhandled).toBeFalsy()
    expect(error.headers).toBe(headers)
  })

  it('keeps falsy data and the symbols the error carries', () => {
    const context = Symbol.for('nuxt:dev:context')
    const raised = new HTTPError('Empty', 400, undefined, 0)
    Object.defineProperty(raised, context, { value: { route: '/' }, configurable: true })
    const error = toH3Error(raised) as ReturnType<typeof createError> & Record<symbol, unknown>

    expect(error.data).toBe(0)
    expect(error[context]).toEqual({ route: '/' })
  })

  it('leaves other errors as they are', () => {
    const plain = new Error('boom')
    const unhandled = new HTTPError('boom', 500, undefined, undefined, undefined, true)
    const h3 = createError({ statusCode: 400 })

    expect(toH3Error(plain)).toBe(plain)
    expect(toH3Error(unhandled)).toBe(unhandled)
    expect(toH3Error(h3)).toBe(h3)
    expect(toH3Error('thrown')).toBe('thrown')
  })
})
