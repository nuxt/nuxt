import { describe, expect, it } from 'vitest'
import type { AppConfigSchemaEntry } from '@nuxt/schema/internal'

import { createAppConfigJSONSchema } from '../src/core/schema.ts'

function createEntry (path: string[], json: Record<string, unknown>, module = true): AppConfigSchemaEntry {
  return { path, json, node: { p: {} }, required: false, module }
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

  it('renames an anchor that two entries declare', () => {
    const schema = createAppConfigJSONSchema([
      createEntry(['theme'], { type: 'object', properties: { color: { $ref: '#item' } }, $defs: { item: { $anchor: 'item', type: 'string' } } }),
      createEntry(['layout'], { type: 'object', properties: { size: { $ref: '#item' } }, $defs: { item: { $anchor: 'item', type: 'number' } } }),
    ])

    expect(schema).toMatchObject({
      $defs: {
        item: { $anchor: 'item', type: 'string' },
        item_1: { $anchor: 'item_1', type: 'number' },
      },
      properties: { appConfig: { properties: {
        theme: { properties: { color: { $ref: '#item' } } },
        layout: { properties: { size: { $ref: '#item_1' } } },
      } } },
    })
    expect([...JSON.stringify(schema).matchAll(/"\$anchor":"([^"]+)"/g)].map(match => match[1])).toEqual(['item', 'item_1'])
  })

  it('keeps the anchor a retained reference points at', () => {
    const schema = createAppConfigJSONSchema([
      createEntry(['theme'], { type: 'object', properties: { palette: { $anchor: 'item', type: 'object', properties: { child: { $ref: '#item' } } } } }),
      createEntry(['theme', 'palette'], { $anchor: 'item', type: 'object', properties: { label: { type: 'string' } } }, false),
    ])

    expect(schema).toMatchObject({
      properties: { appConfig: { properties: { theme: { properties: { palette: {
        $anchor: 'item',
        properties: { label: { type: 'string' }, child: { $ref: '#item' } },
      } } } } } },
    })
    expect([...JSON.stringify(schema).matchAll(/"\$anchor":"item"/g)]).toHaveLength(1)
  })

  it('renames an anchor a merged entry declares away from the merged value', () => {
    const schema = createAppConfigJSONSchema([
      createEntry(['theme'], { type: 'object', properties: { colour: { $anchor: 'item', type: 'string' }, palette: { type: 'object', properties: { base: { type: 'string' } } } } }),
      createEntry(['theme', 'palette'], { type: 'object', properties: { size: { $anchor: 'item', type: 'number' }, copy: { $ref: '#item' } } }, false),
    ])

    expect(schema).toMatchObject({
      properties: { appConfig: { properties: { theme: { properties: {
        colour: { $anchor: 'item', type: 'string' },
        palette: { properties: {
          base: { type: 'string' },
          size: { $anchor: 'item_1', type: 'number' },
          copy: { $ref: '#item_1' },
        } },
      } } } } },
    })
    expect([...JSON.stringify(schema).matchAll(/"\$anchor":"item"/g)]).toHaveLength(1)
  })
})
