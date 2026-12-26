import { defineComponent, h, nextTick } from 'vue'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { mountSuspended } from '@nuxt/test-utils/runtime'

import { navigateTo, useRouter } from '#app/composables/router'
import { preloadComponents } from '#app/composables/preload'
import { useNuxtApp } from '#app/nuxt'
import { useAsyncData } from '#app/composables/asyncData'
import { $cookie, useCookie } from '#app/composables/cookie'
import { definePayloadReviver } from '#app/composables/payload'
import { defineKeyedFunctionFactory } from '../../../packages/nuxt/src/compiler/runtime'
import { withDiagnostics } from '../../capture-console.ts'

describe('navigation diagnostics (dev)', () => {
  it('reports a full message when navigating to an external URL by default', () => {
    withDiagnostics(() => {
      expect(() => navigateTo('https://test.com')).toThrowErrorMatchingInlineSnapshot('[NUXT_E2001: Navigating to external URL `https://test.com` is not allowed by default.]')
    }, 'NUXT_E2001')
  })

  it('reports a full message when navigating to script/data URLs', () => {
    withDiagnostics(() => {
      for (const url of ['data:alert("hi")', '\0data:alert("hi")']) {
        expect(() => navigateTo(url, { external: true })).toThrow('with `data:` protocol.')
      }
    }, ['NUXT_E2002', 'NUXT_E2002'])
  })
})

describe('cookie diagnostics (dev)', () => {
  it('warns once per cookie when $cookie.set writes one that has already expired', () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})

    $cookie.set('diagnostics-fresh', 'value', { maxAge: 60 })
    $cookie.remove('diagnostics-fresh')
    expect(warn).not.toHaveBeenCalled()

    $cookie.set('diagnostics-expired', 'value', { maxAge: 0 })
    $cookie.set('diagnostics-expired', 'again', { maxAge: 0 })
    $cookie.set('diagnostics-expired-date', 'value', { expires: new Date(0) })
    expect(warn).toHaveBeenCalledTimes(2)
    expect(warn).toHaveBeenCalledWith(expect.stringContaining('[NUXT_E7005] Cookie `diagnostics-expired` was not set because it has already expired.'))
    expect(warn).toHaveBeenCalledWith(expect.stringContaining('[NUXT_E7005] Cookie `diagnostics-expired-date` was not set because it has already expired.'))

    warn.mockRestore()
  })

  it('warns once when useCookie is created with expired options, not on every write', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})

    const cookie = useCookie('diagnostics-use-cookie', { maxAge: 0 })
    expect(warn).toHaveBeenCalledTimes(1)
    expect(warn).toHaveBeenCalledWith(expect.stringContaining('[NUXT_E7005] Cookie `diagnostics-use-cookie`'))

    cookie.value = 'first'
    await nextTick()
    cookie.value = 'second'
    await nextTick()
    expect(warn).toHaveBeenCalledTimes(1)

    warn.mockRestore()
  })
})

describe('useAsyncData diagnostics (dev)', () => {
  let uniqueKey: string
  let counter = 0

  beforeEach(() => {
    uniqueKey = `key-${++counter}`
  })

  async function mountWithAsyncData (...args: any[]) {
    let res!: ReturnType<typeof useAsyncData>
    const component = defineComponent({
      setup () {
        res = useAsyncData(...args as [any])
        return () => h('div', [res.data.value as any])
      },
    })

    const c = await mountSuspended(component)
    const { then: _then, catch: _catch, finally: _finally, ...asyncData } = res
    return Object.assign(c, asyncData)
  }

  it('reports a full message when the key is empty', () => {
    withDiagnostics(() => {
      expect(() => useAsyncData('', () => Promise.resolve('test'))).toThrowErrorMatchingInlineSnapshot('[NUXT_E3008: `useAsyncData` key must be a non-empty string.]')
    }, 'NUXT_E3008')
  })

  it('warns when incompatible options are detected for the same key', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})

    await mountWithAsyncData('dedupedKey3', () => Promise.resolve('test'), { deep: false })
    expect(warn).not.toHaveBeenCalled()
    await mountWithAsyncData('dedupedKey3', () => Promise.resolve('test'), { deep: true })
    expect(warn).toHaveBeenCalledWith(expect.stringMatching(
      /\[NUXT_E3004\] Incompatible options detected for "dedupedKey3":\n- mismatching `deep` option\n├▶ fix: You can use a different key or move the call to a composable to ensure the options are shared across calls.\n╰▶ sources: .*:\d+:\d+/,
    ))

    let count = 0
    for (const opt of ['transform', 'pick', 'getCachedData'] as const) {
      warn.mockClear()
      count++

      await mountWithAsyncData(`${uniqueKey}-${count}`, () => Promise.resolve('test'), { [opt]: () => ({}) })
      await mountWithAsyncData(`${uniqueKey}-${count}`, () => Promise.resolve('test'), { [opt]: () => ({}) })
      expect(warn).not.toHaveBeenCalled()
      await mountWithAsyncData(`${uniqueKey}-${count}`, () => Promise.resolve('test'))
      expect(warn).toHaveBeenCalledWith(
        expect.stringMatching(
          new RegExp(`\\[NUXT_E3004\\] Incompatible options detected for "${uniqueKey}-${count}":\n- different \`${opt}\` option\n├▶ fix: You can use a different key or move the call to a composable to ensure the options are shared across calls.\n╰▶ sources: .*:\\d+:\\d+`),
        ))
    }

    warn.mockClear()
    count++

    await mountWithAsyncData(`${uniqueKey}-${count}`, () => Promise.resolve('test'), { serialize: false })
    expect(warn).not.toHaveBeenCalled()
    await mountWithAsyncData(`${uniqueKey}-${count}`, () => Promise.resolve('test'))
    expect(warn).toHaveBeenCalledWith(
      expect.stringMatching(
        new RegExp(`\\[NUXT_E3004\\] Incompatible options detected for "${uniqueKey}-${count}":\n- different \`serialize\` option\n├▶ fix: You can use a different key or move the call to a composable to ensure the options are shared across calls.\n╰▶ sources: .*:\\d+:\\d+`),
      ))

    warn.mockClear()
    count++

    await mountWithAsyncData(`${uniqueKey}-${count}`, () => Promise.resolve('test'), { middleware: [(next: () => Promise<unknown>) => next()] })
    await mountWithAsyncData(`${uniqueKey}-${count}`, () => Promise.resolve('test'), { middleware: [(next: () => Promise<unknown>) => next()] })
    expect(warn).not.toHaveBeenCalled()
    await mountWithAsyncData(`${uniqueKey}-${count}`, () => Promise.resolve('test'))
    expect(warn).toHaveBeenCalledWith(
      expect.stringMatching(
        new RegExp(`\\[NUXT_E3004\\] Incompatible options detected for "${uniqueKey}-${count}":\n- different \`middleware\` option\n├▶ fix: You can use a different key or move the call to a composable to ensure the options are shared across calls.\n╰▶ sources: .*:\\d+:\\d+`),
      ))

    warn.mockClear()
    count++

    await mountWithAsyncData(`${uniqueKey}-${count}`, () => Promise.resolve('test'))
    expect(warn).not.toHaveBeenCalled()
    await mountWithAsyncData(`${uniqueKey}-${count}`, () => Promise.resolve('bob'))
    expect(warn).toHaveBeenCalledWith(expect.stringMatching(
      new RegExp(`\\[NUXT_E3004\\] Incompatible options detected for "${uniqueKey}-${count}":\n- different handler\n├▶ fix: You can use a different key or move the call to a composable to ensure the options are shared across calls.\n╰▶ sources: .*:\\d+:\\d+`),
    ))

    warn.mockReset()
  })

  it('warns when called outside setup while a navigation is pending', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    const router = useRouter()
    let release!: () => void
    const blocked = new Promise<void>((resolve) => { release = resolve })
    let enter!: () => void
    const entered = new Promise<void>((resolve) => { enter = resolve })
    const removeGuard = router.beforeResolve(async (to) => {
      if (to.query.pendingAsyncData) {
        enter()
        await blocked
      }
    })

    try {
      const navigation = router.push('/?pendingAsyncData=1')
      await entered
      useAsyncData(uniqueKey, () => Promise.resolve('test'))
      release()
      await navigation
    } finally {
      removeGuard()
    }

    expect(warn).toHaveBeenCalledWith(expect.stringContaining('[NUXT_E3003]'))
    warn.mockReset()
  })
})

describe('compiler macro diagnostics (dev)', () => {
  it('reports a full message when a keyed function factory is called at runtime', () => {
    const factory = defineKeyedFunctionFactory({
      name: 'createUseFetch',
      factory: (a: string, b: number): string => `${a}-${b}`,
    })

    withDiagnostics(() => {
      expect(() => factory('a', 1)).toThrowErrorMatchingInlineSnapshot(`[NUXT_E1007: \`createUseFetch\` is a compiler macro or compiler-hint helper and cannot be called at runtime. Its arguments are meant to be compiled away.]`)
    }, 'NUXT_E1007')
  })
})

describe('payload diagnostics (dev)', () => {
  it('warns once when a reviver has the name of a built-in type', () => {
    const revivers = useNuxtApp()._payloadRevivers
    withDiagnostics(() => {
      definePayloadReviver('Date', data => data)
      definePayloadReviver('Date', data => data)
      definePayloadReviver('DateTime', data => data)
    }, 'NUXT_E7013')
    delete revivers.Date
    delete revivers.DateTime
  })
})

describe('preload diagnostics (dev)', () => {
  it('warns when preloading a component that is not globally registered', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    const nuxtApp = useNuxtApp()
    nuxtApp.vueApp.component('RegisteredGlobal', defineComponent({ setup: () => () => h('div') }))

    await preloadComponents('RegisteredGlobal')
    expect(warn).not.toHaveBeenCalled()

    await preloadComponents(['RegisteredGlobal', 'NotRegistered'])
    expect(warn).toHaveBeenCalledWith(expect.stringContaining('[NUXT_E4023] `NotRegistered` is not a globally registered component'))

    warn.mockReset()
  })
})
