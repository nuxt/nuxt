import { describe, expect, it } from 'vitest'
import { parse, stringify } from 'devalue'
import { reducers } from '#app/plugins/revive-payload.server'

const payloadReducers = Object.fromEntries(reducers)

describe('nuxt:revive-payload:server reducers', () => {
  it('serialises an object carrying the error signature as plain data', () => {
    const payload = { data: { note: { title: 'note', meta: { bio: 'hi', prefs: { __nuxt_error: 1 } } } } }

    expect(parse(stringify(payload, payloadReducers), {})).toEqual(payload)
  })

  it('serialises an object carrying the error signature at any depth', () => {
    const payload = { data: { note: { deep: [{ list: [{ __nuxt_error: 0 }] }] } } }

    expect(parse(stringify(payload, payloadReducers), {})).toEqual(payload)
  })

  it('reduces an error to its JSON form', () => {
    const error = Object.assign(new Error('nope'), {
      __nuxt_error: true as const,
      toJSON: () => ({ status: 404, statusText: 'Not Found', message: 'nope' }),
    })

    expect(parse(stringify(error, payloadReducers), { NuxtError: data => data })).toEqual({ status: 404, statusText: 'Not Found', message: 'nope' })
  })
})
