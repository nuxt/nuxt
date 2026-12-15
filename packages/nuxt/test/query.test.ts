import { describe, expect, it } from 'vitest'
import { parseQuery, stringifyQuery } from '../src/pages/runtime/query'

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
