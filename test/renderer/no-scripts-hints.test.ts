import { afterEach, describe, expect, it, vi } from 'vitest'
import type { NuxtSSRContext } from 'nuxt/app'

const config = vi.hoisted(() => ({
  speculationRules: true,
  viewTransitions: false,
  pagePatterns: ['/about{/}?', '/news/:slug{/}?'],
  noScriptsPatterns: [] as string[],
}))

vi.mock('nuxt/internal/renderer-config', async importOriginal => ({
  ...await importOriginal<Record<string, unknown>>(),
  get NUXT_SPECULATION_RULES () { return config.speculationRules },
  get NUXT_VIEW_TRANSITIONS () { return config.viewTransitions },
  get NUXT_PAGE_PATTERNS () { return config.pagePatterns },
  get NUXT_NO_SCRIPTS_PATTERNS () { return config.noScriptsPatterns },
}))

const { pushNoScriptsHints } = await import('../../packages/nuxt/src/runtime/server/renderer/head.ts')

function hints () {
  const pushed: { script?: { type?: string, innerHTML?: { prefetch?: { where: { href_matches: string } }[] } }[], style?: { innerHTML?: string }[] }[] = []
  const ssrContext = { head: { push: (entry: typeof pushed[number]) => pushed.push(entry) } } as unknown as NuxtSSRContext
  return { pushed, ssrContext }
}

function speculatedPatterns (entry: { innerHTML?: { prefetch?: { where: { href_matches: string } }[] } }) {
  return entry.innerHTML?.prefetch?.map(rule => rule.where.href_matches)
}

afterEach(() => {
  config.speculationRules = true
  config.viewTransitions = false
  config.pagePatterns = ['/about{/}?', '/news/:slug{/}?']
  config.noScriptsPatterns = []
})

describe('pushNoScriptsHints', () => {
  it('speculates the page routes of a page served without scripts', () => {
    const { pushed, ssrContext } = hints()

    pushNoScriptsHints(ssrContext, true)

    expect(pushed).toHaveLength(1)
    expect(pushed[0]!.script![0]!.type).toBe('speculationrules')
    expect(speculatedPatterns(pushed[0]!.script![0]!)).toEqual(['/about{/}?', '/news/:slug{/}?'])
  })

  it('falls back to every same-origin path when there are no pages to enumerate', () => {
    config.pagePatterns = []
    const { pushed, ssrContext } = hints()

    pushNoScriptsHints(ssrContext, true)

    expect(speculatedPatterns(pushed[0]!.script![0]!)).toEqual(['/*'])
  })

  it('speculates the noScripts routes a scripted page can link to', () => {
    config.noScriptsPatterns = ['/no-scripts{/}?']
    const { pushed, ssrContext } = hints()

    pushNoScriptsHints(ssrContext, false)

    expect(speculatedPatterns(pushed[0]!.script![0]!)).toEqual(['/no-scripts{/}?'])
  })

  it('emits nothing for a scripted page with no noScripts routes to link to', () => {
    const { pushed, ssrContext } = hints()

    pushNoScriptsHints(ssrContext, false)

    expect(pushed).toEqual([])
  })

  it('drops the speculation rules but keeps the view transitions when they are disabled', () => {
    config.speculationRules = false
    config.viewTransitions = true
    const { pushed, ssrContext } = hints()

    pushNoScriptsHints(ssrContext, true)

    expect(pushed).toHaveLength(1)
    expect(pushed[0]!.style![0]!.innerHTML).toBe('@view-transition{navigation:auto}')
  })
})
