import { afterEach, describe, expect, it, vi } from 'vitest'

const styleMap = vi.hoisted(() => ({}) as Record<string, () => Promise<string[]>>)
const styleDeps = vi.hoisted(() => ({}) as Record<string, string[]>)

vi.mock('../../src/runtime/server/renderer/build-files', () => ({
  getSSRStyles: () => Promise.resolve(styleMap),
  getSSRStyleDeps: () => Promise.resolve(styleDeps),
}))

const { renderSplitInlineStyles } = await import('../../src/runtime/server/renderer/inline-styles.ts')

describe('renderSplitInlineStyles', () => {
  afterEach(() => {
    for (const key in styleMap) { delete styleMap[key] }
    for (const key in styleDeps) { delete styleDeps[key] }
    vi.unstubAllGlobals()
  })

  it('splits entry styles from the rest', async () => {
    styleMap.entry = () => Promise.resolve(['.shared{}', '.entry{}'])
    styleMap.page = () => Promise.resolve(['.shared{}', '.page{}'])
    expect(await renderSplitInlineStyles(['entry', 'page'], ['entry'])).toEqual([
      [{ innerHTML: '.shared{}' }, { innerHTML: '.entry{}' }],
      [{ innerHTML: '.page{}' }],
    ])
  })

  it('orders static dependencies before their importers', async () => {
    styleMap.page = () => Promise.resolve(['.from-parent{}'])
    styleMap.child = () => Promise.resolve(['.child-box{}'])
    styleDeps.page = ['child']
    expect(await renderSplitInlineStyles(['page', 'child'], [])).toEqual([
      [],
      [{ innerHTML: '.child-box{}' }, { innerHTML: '.from-parent{}' }],
    ])
  })

  it('orders transitive and diamond static dependencies before every importer while preserving sibling order', async () => {
    styleMap.page = () => Promise.resolve(['.page{}'])
    styleMap.parentA = () => Promise.resolve(['.parent-a{}'])
    styleMap.parentB = () => Promise.resolve(['.parent-b{}'])
    styleMap.shared = () => Promise.resolve(['.shared{}'])
    styleDeps.page = ['parentA', 'parentB']
    styleDeps.parentA = ['shared']
    styleDeps.parentB = ['shared']
    expect(await renderSplitInlineStyles(['page', 'parentA', 'shared', 'parentB'], [])).toEqual([
      [],
      [
        { innerHTML: '.shared{}' },
        { innerHTML: '.parent-a{}' },
        { innerHTML: '.parent-b{}' },
        { innerHTML: '.page{}' },
      ],
    ])
  })

  it('preserves render order for unrelated dynamic boundaries and async children', async () => {
    styleMap.layout = () => Promise.resolve(['.layout{}'])
    styleMap.page = () => Promise.resolve(['.page{}'])
    styleMap.child = () => Promise.resolve(['.child{}'])
    styleMap.lazyChild = () => Promise.resolve(['.lazy-child{}'])
    styleDeps.page = ['child']
    expect(await renderSplitInlineStyles(['layout', 'page', 'child', 'lazyChild'], [])).toEqual([
      [],
      [
        { innerHTML: '.layout{}' },
        { innerHTML: '.child{}' },
        { innerHTML: '.page{}' },
        { innerHTML: '.lazy-child{}' },
      ],
    ])
  })

  it('walks through unrendered intermediate dependencies without loading their styles', async () => {
    const unusedLoader = vi.fn(() => Promise.resolve(['.unused{}']))
    styleMap.page = () => Promise.resolve(['.page{}'])
    styleMap.unused = unusedLoader
    styleMap.shared = () => Promise.resolve(['.shared{}'])
    styleDeps.page = ['unused']
    styleDeps.unused = ['shared']
    expect(await renderSplitInlineStyles(['page', 'shared'], [])).toEqual([
      [],
      [{ innerHTML: '.shared{}' }, { innerHTML: '.page{}' }],
    ])
    expect(unusedLoader).not.toHaveBeenCalled()
  })

  it('handles cycles in style dependencies without recursing infinitely', async () => {
    styleMap.a = () => Promise.resolve(['.a{}'])
    styleMap.b = () => Promise.resolve(['.b{}'])
    styleDeps.a = ['b']
    styleDeps.b = ['a']
    expect(await renderSplitInlineStyles(['a', 'b'], [])).toEqual([
      [],
      [{ innerHTML: '.b{}' }, { innerHTML: '.a{}' }],
    ])
  })

  it('ignores prototype keys on styleDeps and styleMap', async () => {
    styleMap.page = () => Promise.resolve(['.page{}'])
    expect(await renderSplitInlineStyles(['constructor', 'page'], [])).toEqual([
      [],
      [{ innerHTML: '.page{}' }],
    ])
  })

  it.each([
    ['caches loaded styles in production', false, 1],
    ['reloads styles on every render in development', true, 3],
  ])('%s', async (_, dev, loads) => {
    vi.stubGlobal('__TEST_DEV__', dev)
    const loader = vi.fn(() => Promise.resolve(['.page{}']))
    styleMap.page = loader
    for (let i = 0; i < 3; i++) {
      expect(await renderSplitInlineStyles(['page'], [])).toEqual([[], [{ innerHTML: '.page{}' }]])
    }
    expect(loader).toHaveBeenCalledTimes(loads)
  })

  it('retries a loader that rejected', async () => {
    const loader = vi.fn()
      .mockRejectedValueOnce(new Error('failed'))
      .mockResolvedValue(['.page{}'])
    styleMap.page = loader
    await expect(renderSplitInlineStyles(['page'], [])).rejects.toThrow('failed')
    expect(await renderSplitInlineStyles(['page'], [])).toEqual([[], [{ innerHTML: '.page{}' }]])
  })
})
