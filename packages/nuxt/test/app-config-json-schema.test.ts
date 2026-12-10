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

  it('lets a nested override win over an `anyOf` parent', () => {
    const schema = createAppConfigJSONSchema([
      createEntry(['theme'], {
        anyOf: [
          { type: 'object', properties: { mode: { enum: ['a', 'b'] } } },
          { type: 'object', properties: { other: { type: 'string' } } },
        ],
      }),
      createEntry(['theme', 'mode'], { type: 'string', const: 'c' }, false),
    ])

    expect(schema.properties.appConfig.properties).toEqual({
      theme: {
        anyOf: [
          { type: 'object' },
          { type: 'object', properties: { other: { type: 'string' } } },
        ],
        properties: { mode: { type: 'string', const: 'c' } },
      },
    })
  })

  it('lets a nested override win over a `oneOf` parent without causing multiple branches to match', () => {
    const schema = createAppConfigJSONSchema([
      createEntry(['theme'], {
        oneOf: [
          { type: 'object', properties: { mode: { const: 'a' }, aOpt: { type: 'string' } }, required: ['mode'] },
          { type: 'object', properties: { mode: { const: 'b' }, bOpt: { type: 'number' } }, required: ['mode'] },
        ],
      }),
      createEntry(['theme', 'mode'], { type: 'string', const: 'c' }, false),
    ])

    expect(schema.properties.appConfig.properties).toEqual({
      theme: {
        anyOf: [
          { type: 'object', properties: { aOpt: { type: 'string' } } },
          { type: 'object', properties: { bOpt: { type: 'number' } } },
        ],
        properties: { mode: { type: 'string', const: 'c' } },
      },
    })
  })

  it('lets a nested override win over an `allOf` parent while keeping other branch constraints', () => {
    const schema = createAppConfigJSONSchema([
      createEntry(['theme'], {
        allOf: [
          { type: 'object', properties: { mode: { enum: ['a', 'b'] }, accent: { type: 'string' } }, required: ['mode', 'accent'] },
          { type: 'object', properties: { size: { type: 'number' } }, required: ['size'] },
        ],
      }),
      createEntry(['theme', 'mode'], { type: 'string', const: 'c' }, false),
    ])

    expect(schema.properties.appConfig.properties).toEqual({
      theme: {
        allOf: [
          { type: 'object', properties: { accent: { type: 'string' } }, required: ['accent'] },
          { type: 'object', properties: { size: { type: 'number' } }, required: ['size'] },
        ],
        properties: { mode: { type: 'string', const: 'c' } },
      },
    })
  })

  it('lets a nested override win over a `$ref` parent without mutating `$defs`', () => {
    const schema = createAppConfigJSONSchema([
      createEntry(['theme'], {
        $ref: '#/$defs/theme',
        $defs: { theme: { type: 'object', properties: { mode: { type: 'number' } }, required: ['mode'] } },
      }),
      createEntry(['other'], {
        $ref: '#/$defs/theme',
        $defs: { theme: { type: 'object', properties: { mode: { type: 'number' } }, required: ['mode'] } },
      }),
      createEntry(['theme', 'mode'], { type: 'string' }, false),
    ])

    expect(schema).toEqual({
      $schema: 'https://json-schema.org/draft/2020-12/schema',
      type: 'object',
      $defs: {
        theme: { type: 'object', properties: { mode: { type: 'number' } }, required: ['mode'] },
      },
      properties: {
        appConfig: {
          type: 'object',
          properties: {
            theme: { type: 'object', properties: { mode: { type: 'string' } } },
            other: { $ref: '#/$defs/theme' },
          },
        },
      },
    })
  })

  it('keeps unrelated properties and constraints of composed and `$ref` parents', () => {
    const schema = createAppConfigJSONSchema([
      createEntry(['composed'], {
        anyOf: [
          { type: 'object', properties: { mode: { enum: ['a', 'b'] }, accent: { type: 'string' } }, required: ['mode', 'accent'], additionalProperties: false },
          { type: 'object', properties: { other: { type: 'string' } }, required: ['other'], additionalProperties: false },
        ],
      }),
      createEntry(['composed', 'mode'], { type: 'string', const: 'c' }, false),
      createEntry(['referenced'], {
        $ref: '#/$defs/card',
        $defs: {
          card: {
            $anchor: 'card',
            type: 'object',
            properties: { mode: { type: 'number' }, title: { type: 'string' } },
            required: ['mode', 'title'],
          },
        },
      }),
      createEntry(['referenced', 'mode'], { type: 'string' }, false),
    ])

    expect(schema.properties.appConfig.properties).toEqual({
      composed: {
        anyOf: [
          { type: 'object', properties: { mode: {}, accent: { type: 'string' } }, required: ['accent'], additionalProperties: false },
          { type: 'object', properties: { other: { type: 'string' }, mode: {} }, required: ['other'], additionalProperties: false },
        ],
        properties: { mode: { type: 'string', const: 'c' } },
      },
      referenced: {
        type: 'object',
        properties: { mode: { type: 'string' }, title: { type: 'string' } },
        required: ['title'],
      },
    })
    expect([...JSON.stringify(schema).matchAll(/"\$anchor":"card"/g)]).toHaveLength(1)
  })

  it('relaxes deeply nested properties and `$ref` branches inside composed parents', () => {
    const schema = createAppConfigJSONSchema([
      createEntry(['theme'], {
        anyOf: [
          { $ref: '#/$defs/branchA' },
          { $ref: '#/$defs/branchB' },
        ],
        $defs: {
          branchA: {
            type: 'object',
            properties: {
              palette: {
                type: 'object',
                properties: { primary: { type: 'string' }, secondary: { type: 'string' } },
                required: ['primary', 'secondary'],
              },
            },
          },
          branchB: {
            type: 'object',
            properties: { other: { type: 'string' } },
          },
        },
      }),
      createEntry(['theme', 'palette', 'primary'], { type: 'number' }, false),
    ])

    expect(schema.properties.appConfig.properties).toEqual({
      theme: {
        anyOf: [
          {
            type: 'object',
            properties: {
              palette: {
                type: 'object',
                properties: { secondary: { type: 'string' } },
                required: ['secondary'],
              },
            },
          },
          { $ref: '#/$defs/branchB' },
        ],
        properties: {
          palette: {
            type: 'object',
            properties: { primary: { type: 'number' } },
          },
        },
      },
    })
    expect(schema.$defs).toEqual({
      branchA: {
        type: 'object',
        properties: {
          palette: {
            type: 'object',
            properties: { primary: { type: 'string' }, secondary: { type: 'string' } },
            required: ['primary', 'secondary'],
          },
        },
      },
      branchB: {
        type: 'object',
        properties: { other: { type: 'string' } },
      },
    })
  })

  it('preserves reference and sibling property constraints outside the overridden property', () => {
    const schema = createAppConfigJSONSchema([
      createEntry(['theme'], {
        $ref: '#/$defs/theme',
        properties: { title: { minLength: 1 } },
        $defs: {
          theme: {
            type: 'object',
            properties: { mode: { type: 'number' }, title: { type: 'string' } },
            required: ['mode', 'title'],
          },
        },
      }),
      createEntry(['theme', 'mode'], { type: 'string' }, false),
    ])

    expect(schema.properties.appConfig.properties).toEqual({
      theme: {
        type: 'object',
        properties: {
          mode: { type: 'string' },
          title: { allOf: [{ minLength: 1 }, { type: 'string' }] },
        },
        required: ['title'],
      },
    })
  })

  it('preserves unrelated composed constraints when a same-path object entry overrides a property', () => {
    const schema = createAppConfigJSONSchema([
      createEntry(['theme'], {
        type: 'object',
        allOf: [{
          type: 'object',
          properties: { mode: { type: 'number' }, title: { type: 'string' } },
          required: ['mode', 'title'],
        }],
      }),
      createEntry(['theme'], {
        type: 'object',
        properties: { mode: { type: 'string', const: 'c' } },
      }, false),
      createEntry(['primitive'], {
        anyOf: [{ type: 'string' }, { type: 'number' }],
      }),
      createEntry(['primitive'], {
        type: 'object',
        properties: { mode: { type: 'string' } },
      }, false),
    ])

    expect(schema.properties.appConfig.properties).toEqual({
      theme: {
        type: 'object',
        properties: { mode: { type: 'string', const: 'c' } },
        allOf: [{
          type: 'object',
          properties: { title: { type: 'string' } },
          required: ['title'],
        }],
      },
      primitive: {
        type: 'object',
        properties: { mode: { type: 'string' } },
      },
    })
  })

  it('relaxes composed parent constraints for empty-string property keys', () => {
    const schema = createAppConfigJSONSchema([
      createEntry(['theme'], {
        anyOf: [
          { type: 'object', properties: { '': { type: 'number' } }, required: [''] },
          { type: 'object', properties: { other: { type: 'string' } } },
        ],
      }),
      createEntry(['theme', ''], { type: 'string' }, false),
    ])

    expect(schema.properties.appConfig.properties).toEqual({
      theme: {
        anyOf: [
          { type: 'object' },
          { type: 'object', properties: { other: { type: 'string' } } },
        ],
        properties: { '': { type: 'string' } },
      },
    })
  })

  it('keeps `oneOf` intact when branches do not constrain the overridden property', () => {
    const schema = createAppConfigJSONSchema([
      createEntry(['theme'], {
        oneOf: [
          { type: 'object', properties: { mode: {} }, required: ['a'] },
          { type: 'object', properties: { mode: {} }, required: ['b'] },
        ],
      }),
      createEntry(['theme', 'mode'], { type: 'string', const: 'c' }, false),
    ])

    expect(schema.properties.appConfig.properties).toEqual({
      theme: {
        oneOf: [
          { type: 'object', properties: { mode: {} }, required: ['a'] },
          { type: 'object', properties: { mode: {} }, required: ['b'] },
        ],
        properties: { mode: { type: 'string', const: 'c' } },
      },
    })
  })

  it('keeps schema-valued `additionalProperties` constraints on non-overridden descendants', () => {
    const schema = createAppConfigJSONSchema([
      createEntry(['theme'], {
        allOf: [{
          type: 'object',
          additionalProperties: {
            type: 'object',
            properties: { primary: { type: 'string' }, secondary: { type: 'string' } },
            required: ['primary', 'secondary'],
          },
        }],
      }),
      createEntry(['theme', 'palette', 'primary'], { type: 'number' }, false),
    ])

    expect(schema.properties.appConfig.properties).toEqual({
      theme: {
        allOf: [{
          type: 'object',
          properties: {
            palette: {
              type: 'object',
              properties: { secondary: { type: 'string' } },
              required: ['secondary'],
            },
          },
          additionalProperties: {
            type: 'object',
            properties: { primary: { type: 'string' }, secondary: { type: 'string' } },
            required: ['primary', 'secondary'],
          },
        }],
        properties: {
          palette: {
            type: 'object',
            properties: { primary: { type: 'number' } },
          },
        },
      },
    })
  })

  it('decodes URI fragments before splitting JSON Pointer tokens in `$ref`', () => {
    const schema = createAppConfigJSONSchema([
      createEntry(['theme'], {
        type: 'object',
        properties: {
          'source': {
            type: 'object',
            properties: {
              rule: { type: 'object', properties: { mode: { type: 'number' }, label: { type: 'string' } } },
            },
          },
          'source/properties/rule': {
            type: 'object',
            properties: { mode: { type: 'number' }, label: { type: 'boolean' } },
          },
          'alias': { $ref: '#/properties/source%2Fproperties%2Frule' },
        },
      }),
      createEntry(['theme', 'alias', 'mode'], { type: 'string' }, false),
    ])

    expect((schema.properties.appConfig.properties as Record<string, any>).theme.properties.alias).toEqual({
      type: 'object',
      properties: { mode: { type: 'string' }, label: { type: 'string' } },
    })
  })

  it('does not copy `unevaluatedProperties` over a key already evaluated by a sibling `allOf`', () => {
    const schema = createAppConfigJSONSchema([
      createEntry(['theme'], {
        allOf: [{
          type: 'object',
          allOf: [{
            type: 'object',
            properties: {
              palette: {
                type: 'object',
                properties: { primary: { type: 'string' }, secondary: { type: 'number' } },
              },
            },
          }],
          unevaluatedProperties: {
            type: 'object',
            properties: { secondary: { type: 'string' } },
          },
        }],
      }),
      createEntry(['theme', 'palette', 'primary'], { type: 'number' }, false),
    ])

    expect(schema.properties.appConfig.properties).toEqual({
      theme: {
        allOf: [{
          type: 'object',
          properties: { palette: {} },
          allOf: [{
            type: 'object',
            properties: {
              palette: {
                type: 'object',
                properties: { secondary: { type: 'number' } },
              },
            },
          }],
          unevaluatedProperties: {
            type: 'object',
            properties: { secondary: { type: 'string' } },
          },
        }],
        properties: {
          palette: {
            type: 'object',
            properties: { primary: { type: 'number' } },
          },
        },
      },
    })
  })
})
