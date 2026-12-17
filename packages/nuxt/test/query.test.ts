import { describe, expect, it } from 'vitest'
import type { LocationQueryRaw } from 'vue-router'
import { parseQuery, stringifyQuery } from '../src/pages/runtime/query'
import { parseQuery as parseFallbackQuery, stringifyQuery as stringifyFallbackQuery } from '../src/app/utils/query'

describe('query helpers', () => {
  it('parses every value into an array and a key without value as an empty string', () => {
    expect({ ...parseQuery('?a=1&a=2&flag&empty=&b=x+y') }).toEqual({ a: ['1', '2'], flag: [''], empty: [''], b: ['x y'] })
  })

  it('parses keys of the object prototype like other keys', () => {
    expect(Object.entries(parseQuery('constructor=1&__proto__=x&a'))).toEqual([['constructor', ['1']], ['__proto__', ['x']], ['a', ['']]])
  })

  it('leaves nullish values out', () => {
    expect(stringifyQuery({ a: null, b: [null, 'x'], c: 0 })).toBe('b=x&c=0')
  })
})

describe('query helpers without pages', () => {
  it.each([
    '',
    '?',
    '?a=1&a=2&flag&empty=&b=x+y',
    'constructor=1&__proto__=x&a',
    '?q&q=',
    '?%E2%9C%93=%2F%3F%26%3D&bad=%E0%A4%A',
    '?&a',
  ])('parses %j like the router', (search) => {
    expect(Object.entries(parseFallbackQuery(search))).toEqual(Object.entries(parseQuery(search)))
  })

  it.each<LocationQueryRaw>([
    {},
    { a: null, b: [null, 'x'], c: 0, d: undefined },
    { q: '', r: [''], s: [] },
    { a: ['1', 2] },
    { 'a b': 'x y', 'k=': '?&=#+' },
  ])('stringifies %j like the router', (query) => {
    expect(stringifyFallbackQuery(query)).toBe(stringifyQuery(query))
  })

  it('makes ?q and ?q= the same', () => {
    expect(stringifyFallbackQuery(parseFallbackQuery('?q'))).toBe('q=')
  })
})
