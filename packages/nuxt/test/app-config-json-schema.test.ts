import { describe, expect, it } from 'vitest'
import type { AppConfigSchemaEntry } from '@nuxt/schema/internal'

import { createAppConfigJSONSchema } from '../src/core/schema.ts'

function createEntry (path: string[], json: Record<string, unknown>): AppConfigSchemaEntry {
  return { path, json, node: { p: {} }, required: false, module: true }
}

describe('createAppConfigJSONSchema', () => {
  it('keeps a reference to a named anchor', () => {
    const schema = createAppConfigJSONSchema([createEntry(['theme'], {
      type: 'object',
      properties: { color: { $ref: '#item' } },
      $defs: { item: { $anchor: 'item', type: 'string' } },
    })])

    expect(schema).toMatchObject({
      $defs: { item: { $anchor: 'item', type: 'string' } },
      properties: { appConfig: { properties: { theme: { properties: { color: { $ref: '#item' } } } } } },
    })
  })

  it('points a reference into the entry that declares it', () => {
    const schema = createAppConfigJSONSchema([createEntry(['theme'], {
      type: 'object',
      properties: { color: { $ref: '#/properties/dark' }, dark: { type: 'string' } },
    })])

    expect(schema).toMatchObject({
      properties: { appConfig: { properties: { theme: { properties: { color: { $ref: '#/properties/appConfig/properties/theme/properties/dark' } } } } } },
    })
  })
})
