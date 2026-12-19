import { createHash } from 'node:crypto'
import { describe, expect, it, vi } from 'vitest'
import { filterIslandProps, getIslandHash, serializeIslandProps } from '#app/island-hash'
import { findReservedRootIslandPropKey, findUnsafeIslandPropKey } from '#app/island-props'

describe('filterIslandProps', () => {
  it('returns an empty object for nullish input', () => {
    expect(filterIslandProps(undefined)).toEqual({})
    expect(filterIslandProps(null)).toEqual({})
  })

  it('passes through ordinary props', () => {
    expect(filterIslandProps({ a: 1, b: 'x', c: { nested: true } })).toEqual({
      a: 1,
      b: 'x',
      c: { nested: true },
    })
  })

  it('strips Vue scoped-style markers', () => {
    expect(filterIslandProps({
      'data-v-abc123': '',
      'data-v-def456': '',
      'count': 3,
      'label': 'hi',
    })).toEqual({ count: 3, label: 'hi' })
  })

  it('preserves keys that merely contain "data-v-"', () => {
    // Only the prefix is stripped — keys like `extra-data-v-x` are legitimate.
    expect(filterIslandProps({ 'extra-data-v-x': 1, 'data-v-x': 2 })).toEqual({ 'extra-data-v-x': 1 })
  })
})

describe('serializeIslandProps', () => {
  it('matches the props representation sent over the wire', () => {
    expect(serializeIslandProps({
      'data-v-abc123': '',
      'defined': true,
      'optional': undefined,
      'nested': { optional: undefined },
      'items': [undefined, () => {}],
      'callback': () => {},
    })).toBe('{"defined":true,"nested":{},"items":[null,null]}')
  })

  it('returns `{}` for nullish input', () => {
    expect(serializeIslandProps(undefined)).toBe('{}')
    expect(serializeIslandProps(null)).toBe('{}')
  })

  // #35349
  it('drops function values', () => {
    expect(serializeIslandProps({ heading: () => {}, label: 'hi' })).toBe('{"label":"hi"}')
  })

  // #35349
  it('drops `undefined` values', () => {
    expect(serializeIslandProps({ heading: undefined, label: 'hi' })).toBe('{"label":"hi"}')
  })
})

describe('getIslandHash', () => {
  it('does not collide for props whose string values contain serialization delimiters', () => {
    const note = '<img src=x onerror="document.body.dataset.collision=\'executed\'">'
    const a = getIslandHash({ name: 'X', props: { html: '', note } })
    const b = getIslandHash({ name: 'X', props: { html: `',note:'${note}` } })
    expect(a).not.toBe(b)
  })

  it('does not collide for keys containing serialization delimiters', () => {
    const a = getIslandHash({ name: 'X', props: { a: 1, b: 2 } })
    const b = getIslandHash({ name: 'X', props: { 'a:1,b': 2 } })
    expect(a).not.toBe(b)
  })

  it('does not depend on property order', () => {
    expect(getIslandHash({ name: 'X', props: '{"a":1,"b":{"c":2,"d":3}}', context: { y: '1', x: '2' } }))
      .toBe(getIslandHash({ name: 'X', props: '{"b":{"d":3,"c":2},"a":1}', context: { x: '2', y: '1' } }))
  })

  it('agrees whether props are passed as an object or as the serialized string', () => {
    const props = { title: 'Hello World', count: 3 }
    expect(getIslandHash({ name: 'X', props })).toBe(getIslandHash({ name: 'X', props: JSON.stringify(props) }))
  })

  // #35349
  it('is stable across the JSON round-trip for dropped values', () => {
    const serialized = serializeIslandProps({ label: 'hi', onClick: () => {}, missing: undefined })
    expect(getIslandHash({ name: 'X', props: serialized })).toBe(getIslandHash({ name: 'X', props: { label: 'hi' } }))
  })

  // The server hashes attacker-controllable query input before validating it.
  it('does not throw on malformed serialized props', () => {
    expect(() => getIslandHash({ name: 'X', props: '{"a":1' })).not.toThrow()
  })

  it('changes when props change', () => {
    const a = getIslandHash({ name: 'X', props: '{"n":1}' })
    const b = getIslandHash({ name: 'X', props: '{"n":2}' })
    expect(a).not.toBe(b)
  })

  it('changes when context changes', () => {
    const a = getIslandHash({ name: 'X', props: '{}', context: { url: '/a' } })
    const b = getIslandHash({ name: 'X', props: '{}', context: { url: '/b' } })
    expect(a).not.toBe(b)
  })

  it('changes when name changes', () => {
    const a = getIslandHash({ name: 'A', props: '{}' })
    const b = getIslandHash({ name: 'B', props: '{}' })
    expect(a).not.toBe(b)
  })

  it('changes when source changes', () => {
    const a = getIslandHash({ name: 'X', props: '{}' })
    const b = getIslandHash({ name: 'X', props: '{}', source: 'https://remote.example' })
    expect(a).not.toBe(b)
  })

  it('produces URL-safe output (no - or _)', () => {
    for (let i = 0; i < 20; i++) {
      const h = getIslandHash({ name: 'Comp', props: JSON.stringify({ i, salt: `${i}-${i}` }) })
      expect(h).not.toMatch(/[-_]/)
    }
  })

  it('matches node:crypto SHA-256 base64url across boundary lengths and Unicode inputs', () => {
    for (const value of ['', 'a', 'x'.repeat(55), 'x'.repeat(56), 'x'.repeat(64), 'x'.repeat(130), '日本語🎉🚀']) {
      const actual = getIslandHash({ name: 'Comp', props: { value } })
      const canonical = JSON.stringify(['Comp', { value }, {}, undefined])
      const expected = createHash('sha256').update(canonical).digest('base64url').replace(/[-_]/g, '')
      expect(actual).toBe(expected)
    }
  })

  it('matches the JavaScript implementation when the server runtime has node:crypto', () => {
    const input = { name: 'Comp', props: { value: '日本語🎉🚀' }, context: { url: '/a' } }
    const fallback = getIslandHash(input)
    vi.stubGlobal('__TEST_SERVER__', true)
    try {
      expect(getIslandHash(input)).toBe(fallback)
    } finally {
      vi.unstubAllGlobals()
    }
  })
})

describe('findUnsafeIslandPropKey', () => {
  it('returns undefined for null and undefined', () => {
    expect(findUnsafeIslandPropKey(null)).toBeUndefined()
    expect(findUnsafeIslandPropKey(undefined)).toBeUndefined()
  })

  it('returns undefined for primitives', () => {
    expect(findUnsafeIslandPropKey(42)).toBeUndefined()
    expect(findUnsafeIslandPropKey('hello')).toBeUndefined()
    expect(findUnsafeIslandPropKey(true)).toBeUndefined()
  })

  it('returns undefined for plain objects without a template key', () => {
    expect(findUnsafeIslandPropKey({ foo: 1, bar: 'baz' })).toBeUndefined()
    expect(findUnsafeIslandPropKey({ content: { title: 'Hello' }, items: [{ label: 'One' }] })).toBeUndefined()
  })

  it('returns undefined for arrays without a template key', () => {
    expect(findUnsafeIslandPropKey([1, 2, 3])).toBeUndefined()
    expect(findUnsafeIslandPropKey([{ ok: true }])).toBeUndefined()
  })

  it('returns the template key at the top level', () => {
    expect(findUnsafeIslandPropKey({ template: '<div>evil</div>' })).toBe('template')
  })

  it('returns the template key when nested in an object', () => {
    expect(findUnsafeIslandPropKey({ as: { template: '<div />' } })).toBe('template')
  })

  it('returns the template key when nested in an array', () => {
    expect(findUnsafeIslandPropKey({ items: [{ id: 1 }, { template: 'evil' }] })).toBe('template')
  })

  it('does not match keys that merely contain template as a substring', () => {
    expect(findUnsafeIslandPropKey({ template_id: 42, pretemplate: true })).toBeUndefined()
  })

  it('only considers own enumerable properties', () => {
    const inherited = Object.create({ template: '<div />' })
    inherited.label = 'safe'
    expect(findUnsafeIslandPropKey({ inherited })).toBeUndefined()
  })

  it('handles circular values without infinite loop', () => {
    const value: Record<string, unknown> = {}
    value.self = value
    expect(findUnsafeIslandPropKey(value)).toBeUndefined()
  })
})

describe('findReservedRootIslandPropKey', () => {
  const undeclared = {}

  it('returns undefined for nullish, primitives, and arrays', () => {
    expect(findReservedRootIslandPropKey(null, undeclared)).toBeUndefined()
    expect(findReservedRootIslandPropKey(undefined, undeclared)).toBeUndefined()
    expect(findReservedRootIslandPropKey('as', undeclared)).toBeUndefined()
    expect(findReservedRootIslandPropKey([{ as: 'iframe' }], undeclared)).toBeUndefined()
  })

  it('returns the reserved key when the island does not declare `as`', () => {
    expect(findReservedRootIslandPropKey({ as: 'iframe' }, undeclared)).toBe('as')
    expect(findReservedRootIslandPropKey({ as: { some: 'object' }, other: 1 }, undeclared)).toBe('as')
    expect(findReservedRootIslandPropKey({ as: 'iframe' }, { props: { other: String } })).toBe('as')
    expect(findReservedRootIslandPropKey({ as: 'iframe' }, { props: ['other'] })).toBe('as')
  })

  it('allows `as` when the island declares it', () => {
    expect(findReservedRootIslandPropKey({ as: 'iframe' }, { props: { as: String } })).toBeUndefined()
    expect(findReservedRootIslandPropKey({ as: 'iframe' }, { props: ['as'] })).toBeUndefined()
  })

  it('allows `as` when the island opts out of attribute inheritance', () => {
    expect(findReservedRootIslandPropKey({ as: 'iframe' }, { inheritAttrs: false })).toBeUndefined()
  })

  it('returns `as` for a `^`-prefixed key even when the unprefixed prop is declared', () => {
    expect(findReservedRootIslandPropKey({ '^as': 'iframe' }, undeclared)).toBe('as')
    expect(findReservedRootIslandPropKey({ '^as': 'iframe' }, { props: ['as'] })).toBe('as')
    expect(findReservedRootIslandPropKey({ '^as': 'iframe' }, { inheritAttrs: false })).toBeUndefined()
  })

  it('ignores `as` nested below the top level', () => {
    expect(findReservedRootIslandPropKey({ user: { as: 'iframe' } }, undeclared)).toBeUndefined()
    expect(findReservedRootIslandPropKey({ items: [{ as: 'iframe' }] }, undeclared)).toBeUndefined()
  })

  it('returns `hasOwnProperty` when the island does not declare it', () => {
    expect(findReservedRootIslandPropKey({ hasOwnProperty: 'x' }, undeclared)).toBe('hasOwnProperty')
    expect(findReservedRootIslandPropKey({ '^hasOwnProperty': 'x' }, undeclared)).toBe('hasOwnProperty')
    expect(findReservedRootIslandPropKey({ title: 'ok', hasOwnProperty: 'x' }, { props: ['title'] })).toBe('hasOwnProperty')
  })

  it('returns `hasOwnProperty` when the island opts out of attribute inheritance', () => {
    expect(findReservedRootIslandPropKey({ hasOwnProperty: 'x' }, { inheritAttrs: false })).toBe('hasOwnProperty')
    expect(findReservedRootIslandPropKey({ '^hasOwnProperty': 'x' }, { inheritAttrs: false })).toBe('hasOwnProperty')
    expect(findReservedRootIslandPropKey({ as: 'div', hasOwnProperty: 'x' }, { inheritAttrs: false })).toBe('hasOwnProperty')
  })

  it('allows `hasOwnProperty` when the island declares it', () => {
    expect(findReservedRootIslandPropKey({ hasOwnProperty: 'x' }, { props: ['hasOwnProperty'] })).toBeUndefined()
    expect(findReservedRootIslandPropKey({ hasOwnProperty: 'x' }, { props: { hasOwnProperty: String }, inheritAttrs: false })).toBeUndefined()
  })

  it('does not match keys that merely contain `as`', () => {
    expect(findReservedRootIslandPropKey({ aside: 1, hasChildren: true, canvas: 'x' }, undeclared)).toBeUndefined()
  })

  it('recognizes reserved props declared through mixins, extends, or __vccOpts', () => {
    expect(findReservedRootIslandPropKey({ as: 'span' }, { mixins: [{ props: ['as'] }] })).toBeUndefined()
    expect(findReservedRootIslandPropKey({ as: 'span' }, { extends: { props: { as: String } } })).toBeUndefined()
    expect(findReservedRootIslandPropKey({ as: 'span' }, { __vccOpts: { props: ['as'] } })).toBeUndefined()
  })

  it('does not mutate prototype when filtering __proto__ in island props', () => {
    const parsed = JSON.parse('{"__proto__":{"polluted":1},"ok":2}')
    const filtered = filterIslandProps(parsed)
    expect(Object.getPrototypeOf(filtered)).toBeNull()
    expect(filtered.polluted).toBeUndefined()
    expect(filtered.ok).toBe(2)
  })
})
