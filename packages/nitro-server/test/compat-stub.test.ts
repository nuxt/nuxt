import { describe, expect, it } from 'vitest'

import * as stub from '../src/runtime/utils/compat-stub.ts'
import * as entry from '../../nitro-compat/src/runtime/entry.ts'

describe('#nuxt-compat/runtime', () => {
  it('exports the same names from the compat entry and the stub', () => {
    expect(Object.keys(entry).sort()).toEqual(Object.keys(stub).sort())
  })
})
