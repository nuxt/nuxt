import { afterEach, describe, expect, it, vi } from 'vitest'

const styleMap = vi.hoisted(() => ({}) as Record<string, () => Promise<string[]>>)

vi.mock('../../src/runtime/server/renderer/build-files', () => ({
  getSSRStyles: () => Promise.resolve(styleMap),
}))

const { renderSplitInlineStyles } = await import('../../src/runtime/server/renderer/inline-styles.ts')

describe('renderSplitInlineStyles', () => {
  afterEach(() => {
    for (const key in styleMap) { delete styleMap[key] }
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

  // https://github.com/nuxt/nuxt/issues/37477
  it('orders component styles child before parent', async () => {
    styleMap.page = () => Promise.resolve(['.from-parent{}'])
    styleMap.child = () => Promise.resolve(['.child-box{}'])
    expect(await renderSplitInlineStyles(['page', 'child'], [])).toEqual([
      [],
      [{ innerHTML: '.child-box{}' }, { innerHTML: '.from-parent{}' }],
    ])
  })

  it('orders nested component styles deepest first', async () => {
    styleMap.page = () => Promise.resolve(['.page{}'])
    styleMap.child = () => Promise.resolve(['.child{}'])
    styleMap.grandchild = () => Promise.resolve(['.grandchild{}'])
    expect(await renderSplitInlineStyles(['page', 'child', 'grandchild'], [])).toEqual([
      [],
      [{ innerHTML: '.grandchild{}' }, { innerHTML: '.child{}' }, { innerHTML: '.page{}' }],
    ])
  })

  it('keeps entry style order while reversing component styles', async () => {
    styleMap.entry = () => Promise.resolve(['.shared{}', '.entry{}'])
    styleMap.page = () => Promise.resolve(['.shared{}', '.page{}'])
    styleMap.child = () => Promise.resolve(['.child{}'])
    expect(await renderSplitInlineStyles(['entry', 'page', 'child'], ['entry'])).toEqual([
      [{ innerHTML: '.shared{}' }, { innerHTML: '.entry{}' }],
      [{ innerHTML: '.child{}' }, { innerHTML: '.page{}' }],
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
