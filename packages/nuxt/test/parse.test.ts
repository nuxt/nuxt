import { beforeEach, describe, expect, it } from 'vitest'
import { clearParseCache, parseModule, parseWithScope } from '../src/core/utils/parse.ts'

describe('parseModule', () => {
  beforeEach(() => clearParseCache())

  it('infers JSX from filenames with bundler queries', () => {
    const result = parseModule('export const view = <div />', '/project/view.jsx?direct')
    expect(result.errors).toEqual([])
    expect(result.program.body[0]?.type).toBe('ExportNamedDeclaration')
  })

  it('does not reuse a parse across languages', () => {
    const code = 'const value = <number>input'
    const tsResult = parseModule(code, 'a.ts')
    expect(tsResult.errors).toEqual([])
    expect(parseModule(code, 'a.tsx').errors.length).toBeGreaterThan(0)
    expect(parseModule(code, 'b.ts')).toBe(tsResult)
    expect(parseModule(code, 'c.vue', { lang: 'ts' })).toBe(tsResult)
  })

  it('honors extra parser options after the same source has been cached', () => {
    const code = 'export const value = 1'
    expect(parseModule(code, 'a.js').errors).toEqual([])
    expect(parseModule(code, 'a.js', { sourceType: 'script' }).errors.length).toBeGreaterThan(0)
    expect(parseModule(code, 'a.js', { sourceType: 'module' }).errors).toEqual([])
  })

  it('caches and clears parseWithScope results', () => {
    const code = 'const x = 1'
    const first = parseWithScope(code, 'a.ts')
    expect(parseWithScope(code, 'b.ts')).toBe(first)
    clearParseCache()
    expect(parseWithScope(code, 'a.ts')).not.toBe(first)
  })
})
