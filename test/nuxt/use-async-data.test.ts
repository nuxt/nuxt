/// <reference path="../fixtures/basic/.nuxt/nuxt.d.ts" />

import { setFlagsFromString } from 'node:v8'
import { runInNewContext } from 'node:vm'
import { afterEach, beforeEach, describe, expect, it, onTestFinished, vi } from 'vitest'
import { defineEventHandler } from 'h3'

import { mountSuspended, registerEndpoint } from '@nuxt/test-utils/runtime'

import { flushPromises } from '@vue/test-utils'
import { Transition, createSSRApp, isShallow, triggerRef, watch, watchSyncEffect } from 'vue'

import type { NuxtApp } from '#app/nuxt'
import * as idleCallback from '#app/compat/idle-callback'
import { clearNuxtData, refreshNuxtData, useAsyncData, useLazyAsyncData, useNuxtData } from '#app/composables/asyncData'
import type { AsyncDataRefreshCause } from '#app/composables/asyncData'
import { NuxtPage } from '#components'
import { captureConsole, withDiagnostics } from '../capture-console.ts'

registerEndpoint('/api/test', defineEventHandler(event => ({
  method: event.req.method,
  headers: Object.fromEntries(event.req.headers.entries()),
})))

registerEndpoint('/api/sleep', defineEventHandler((event) => {
  return new Promise((resolve) => {
    setTimeout(() => {
      resolve({ method: event.req.method, headers: Object.fromEntries(event.req.headers.entries()) })
    }, 100)
  })
}))

beforeEach(() => {
  vi.unstubAllGlobals()
})

describe('useAsyncData', () => {
  let uniqueKey: string
  let counter = 0

  beforeEach(() => {
    uniqueKey = `key-${++counter}`
  })

  type AsyncDataWithoutPromiseMethods = Omit<ReturnType<typeof useAsyncData>, 'then' | 'catch' | 'finally'>
  type MountedWrapper = Awaited<ReturnType<typeof mountSuspended<unknown>>>

  async function mountWithAsyncData (...args: any[]) {
    let res!: ReturnType<typeof useAsyncData>
    const component = defineComponent({
      setup () {
        res = useAsyncData(...args as [any])
        return () => h('div', [res.data.value as any])
      },
    })

    const c = await mountSuspended(component)
    // Avoid returning a thenable here, otherwise Promise will unwrap it.
    const { then: _then, catch: _catch, finally: _finally, ...asyncData } = res
    return Object.assign(c, asyncData) as AsyncDataWithoutPromiseMethods & MountedWrapper
  }

  it('should work at basic level', async () => {
    const res = useAsyncData(() => Promise.resolve('test'))
    expect(Object.keys(res).sort()).toMatchInlineSnapshot(`
      [
        "catch",
        "clear",
        "data",
        "error",
        "execute",
        "finally",
        "pending",
        "refresh",
        "status",
        "then",
      ]
    `)
    expect(res instanceof Promise).toBeTruthy()
    expect(res.data.value).toBe(undefined)
    await res
    expect(res.data.value).toBe('test')
  })

  it('should expose shallow data as a shallow ref', async () => {
    const { data } = await useAsyncData(uniqueKey, () => Promise.resolve({ nested: { value: 'test' } }), { deep: false })

    expect(isShallow(data)).toBe(true)
  })

  it('should expose shallow data as a shallow ref with a reactive key', async () => {
    const key = shallowRef(`${uniqueKey}-a`)
    const { data } = await useAsyncData(key, () => Promise.resolve({ nested: { value: key.value } }), { deep: false })
    const onChange = vi.fn()
    const stop = watch(data, onChange)
    onTestFinished(stop)

    expect(isShallow(data)).toBe(true)
    expect(data.value.nested.value).toBe(`${uniqueKey}-a`)

    data.value.nested.value = 'mutated'
    await nextTick()
    expect(onChange).not.toHaveBeenCalled()

    triggerRef(data)
    await nextTick()
    expect(onChange).toHaveBeenCalledOnce()

    data.value = { nested: { value: 'assigned' } }
    expect(data.value.nested.value).toBe('assigned')

    key.value = `${uniqueKey}-b`
    await nextTick()
    await flushPromises()

    expect(data.value.nested.value).toBe(`${uniqueKey}-b`)
  })

  it('should throw TypeError when key is empty', () => {
    withDiagnostics(() => {
      expect(() => useAsyncData('', () => Promise.resolve('test'))).toThrowErrorMatchingInlineSnapshot(`[NUXT_E3008: https://nuxt.com/docs/5.x/errors/e3008]`)
    }, 'NUXT_E3008')
  })

  it('should keep promise methods after destructuring', async () => {
    const asyncData = useAsyncData(() => Promise.resolve('test'))
    const destructured = { ...asyncData, foo: 'foo' }

    expect(typeof destructured.then).toBe('function')
    expect(typeof destructured.catch).toBe('function')
    expect(typeof destructured.finally).toBe('function')

    expect(destructured.data.value).toBe(undefined)
    await (destructured as Promise<unknown>)
    expect(destructured.data.value).toBe('test')
  })

  it('should not execute with immediate: false', async () => {
    const immediate = await useAsyncData(() => Promise.resolve('test'))
    expect(immediate.data.value).toBe('test')
    expect(immediate.status.value).toBe('success')
    expect(immediate.pending.value).toBe(false)

    const nonimmediate = await useAsyncData(() => Promise.resolve('test'), { immediate: false })
    expect(nonimmediate.data.value).toBe(undefined)
    expect(nonimmediate.status.value).toBe('idle')
    expect(nonimmediate.pending.value).toBe(false)
  })

  it('should capture errors', async () => {
    vi.stubGlobal('__TEST_DEV__', true)
    const logs = captureConsole()
    onTestFinished(logs.restore)

    const { data, error, status, pending } = await useAsyncData(uniqueKey, () => Promise.reject(new Error('test')), { default: () => 'default' })
    expect(data.value).toMatchInlineSnapshot('"default"')
    expect(error.value).toMatchInlineSnapshot('[HTTPError: test]')
    expect(status.value).toBe('error')
    expect(pending.value).toBe(false)
    expect(useNuxtApp().payload._errors[uniqueKey]).toMatchInlineSnapshot('[HTTPError: test]')

    const { data: syncedData, error: syncedError, status: syncedStatus, pending: syncedPending } = await useAsyncData(uniqueKey, () => ({} as any), { immediate: false })

    expect(syncedData.value).toBe(data.value)
    expect(syncedError.value).toBe(error.value)
    expect(syncedStatus.value).toBe(status.value)
    expect(syncedPending.value).toBe(false)
    expect(logs.codes().sort()).toEqual(['NUXT_E3003', 'NUXT_E3003', 'NUXT_E3004'])
  })

  // https://github.com/nuxt/nuxt/issues/23411
  it('should initialize with error set to null when immediate: false', async () => {
    const { error, execute } = useAsyncData(() => Promise.resolve({}), { immediate: false })
    expect(error.value).toBe(undefined)
    await execute()
    expect(error.value).toBe(undefined)
  })

  it('should be accessible with useNuxtData', async () => {
    await useAsyncData(uniqueKey, () => Promise.resolve('test'))
    const data = useNuxtData(uniqueKey)
    expect(data.data.value).toMatchInlineSnapshot('"test"')
    clearNuxtData(uniqueKey)
    expect(data.data.value).toBeUndefined()
    expect(useNuxtData(uniqueKey).data.value).toBeUndefined()
  })

  it('should not treat inherited object properties as shared data', async () => {
    const nuxtApp = useNuxtApp()
    const data = useNuxtData('valueOf')
    const values: unknown[] = []
    const stop = watchSyncEffect(() => { values.push(data.data.value) })
    onTestFinished(stop)

    expect(values).toEqual([undefined])

    nuxtApp.payload.data.valueOf = 'value'
    await nextTick()

    expect(values).toEqual([undefined, 'value'])
    expect(data.data.value).toBe('value')
    clearNuxtData('valueOf')
  })

  it('should be usable _after_ a useNuxtData call', async () => {
    useNuxtApp().payload.data[uniqueKey] = null
    const { data: cachedData } = useNuxtData(uniqueKey)
    expect(cachedData.value).toMatchInlineSnapshot('null')
    const { data } = await useAsyncData(uniqueKey, () => Promise.resolve({ resolved: true }), { server: false })
    expect(cachedData.value).toMatchInlineSnapshot(`
      {
        "resolved": true,
      }
    `)
    expect(data.value).toStrictEqual(cachedData.value)
    clearNuxtData(uniqueKey)
  })

  it('should be usable _after_ a useNuxtData call after navigation', async () => {
    const getData = async () => {
      const wrapper = await mountSuspended(({
        async setup () {
          useNuxtData(uniqueKey)
          const { data } = await useAsyncData(uniqueKey, () => Promise.resolve('foo'))
          return () => h('div', [data.value])
        },
      }))
      try {
        return wrapper.html({ raw: true })
      } finally {
        wrapper.unmount()
      }
    }
    useNuxtApp().payload.data[uniqueKey] = null
    expect(await getData()).toMatchInlineSnapshot(`"<div>foo</div>"`)
    // simulate a second visit to the page
    expect(await getData()).toMatchInlineSnapshot(`"<div>foo</div>"`)
  })

  it('should be refreshable', async () => {
    await useAsyncData(uniqueKey, () => Promise.resolve('test'))
    clearNuxtData(uniqueKey)
    const data = useNuxtData(uniqueKey)
    expect(data.data.value).toBeUndefined()
    await refreshNuxtData(uniqueKey)
    expect(data.data.value).toMatchInlineSnapshot('"test"')
  })

  it('should not wait for idle callback when refreshing after hydration', async () => {
    const nuxtApp = useNuxtApp()
    const isHydrating = nuxtApp.isHydrating
    const requestIdleCallbackSpy = vi.spyOn(idleCallback, 'requestIdleCallback')

    try {
      nuxtApp.isHydrating = false
      await useAsyncData(uniqueKey, () => Promise.resolve('test'))
      clearNuxtData(uniqueKey)
      const data = useNuxtData(uniqueKey)

      await refreshNuxtData(uniqueKey)

      expect(data.data.value).toMatchInlineSnapshot('"test"')
      expect(requestIdleCallbackSpy).not.toHaveBeenCalled()
    } finally {
      nuxtApp.isHydrating = isHydrating
      requestIdleCallbackSpy.mockRestore()
    }
  })

  it('should allow overriding requests', async () => {
    vi.useFakeTimers()

    let count = 0
    let timeout = 0
    // pretending we're hydrating a server rendered app
    const nuxtApp = useNuxtApp()
    nuxtApp.payload.data[uniqueKey] = 1

    const fetcher = vi.fn(() => new Promise(resolve => setTimeout(() => resolve(++count), timeout)))
    const { data, refresh } = await useAsyncData(uniqueKey, fetcher, {
      getCachedData (key, nuxtApp, context) {
        // force bypass cache after first load (equivalent to previous `_initial: false`)
        if (context.cause === 'initial') {
          return nuxtApp.payload.data[key]
        }
      },
    })

    expect(fetcher).not.toHaveBeenCalled()
    expect.soft(count).toBe(0)
    expect.soft(data.value).toBe(1)

    timeout = 100
    const p = refresh({ dedupe: 'cancel' })

    expect(fetcher).toHaveBeenCalled()

    expect.soft(count).toBe(0)
    expect.soft(data.value).toBe(1)

    timeout = 0
    const refreshPromise = refresh()
    vi.advanceTimersByTime(0)
    await refreshPromise

    expect.soft(count).toBe(1)
    expect.soft(data.value).toBe(1)

    vi.advanceTimersByTime(100)
    await p

    expect.soft(count).toBe(2)
    expect.soft(data.value).toBe(1)

    vi.useRealTimers()
  })

  it('should be clearable', async () => {
    const { data, error, pending, status, clear } = await useAsyncData(() => Promise.resolve('test'))
    expect(data.value).toBe('test')

    clear()

    expect(data.value).toBeUndefined()
    expect(error.value).toBe(undefined)
    expect(pending.value).toBe(false)
    expect(status.value).toBe('idle')
  })

  it('should not overwrite cleared data when in-flight request completes', async () => {
    vi.useFakeTimers()

    const { data, status, refresh } = await useAsyncData(uniqueKey, () => Promise.resolve('initial'))
    expect(data.value).toBe('initial')

    // Start a slow refresh
    const refreshPromise = refresh()

    // Clear while the refresh is in flight
    clearNuxtData(uniqueKey)
    expect(data.value).toBeUndefined()
    expect(status.value).toBe('idle')

    // Let the refresh complete
    vi.advanceTimersByTime(0)
    await refreshPromise

    // Data should stay cleared
    expect(data.value).toBeUndefined()
    expect(status.value).toBe('idle')

    vi.useRealTimers()
  })

  it('does not write resolved data to the payload with `serialize: false`', async () => {
    const nuxtApp = useNuxtApp()
    const { data } = await useAsyncData(uniqueKey, () => Promise.resolve('test'), { serialize: false })

    expect(data.value).toBe('test')
    expect(uniqueKey in nuxtApp.payload.data).toBe(false)
  })

  it('does not write cached data to the payload with `serialize: false`', async () => {
    const nuxtApp = useNuxtApp()
    const { data } = await useAsyncData(uniqueKey, () => Promise.resolve('fetched'), {
      serialize: false,
      getCachedData: () => 'cached',
    })

    expect(data.value).toBe('cached')
    expect(uniqueKey in nuxtApp.payload.data).toBe(false)
  })

  it('removes the key from payload.data and _asyncDataPromises on clear', async () => {
    const nuxtApp = useNuxtApp()
    await useAsyncData(uniqueKey, () => Promise.resolve('test'))

    expect(uniqueKey in nuxtApp.payload.data).toBe(true)

    clearNuxtData(uniqueKey)

    expect(uniqueKey in nuxtApp.payload.data).toBe(false)
    expect(uniqueKey in nuxtApp._asyncDataPromises).toBe(false)
  })

  it('should not throw when clearing a key named after an inherited object property', () => {
    expect(() => clearNuxtData('constructor')).not.toThrow()
  })

  it('should have correct status for previously fetched requests', async () => {
    vi.useFakeTimers()

    const route = useRoute()

    const res = await mountWithAsyncData(route.fullPath,
      async () => {
        await new Promise(resolve => setTimeout(resolve, 1))
        return 'test'
      }, { lazy: true },
    )

    expect(res.data.value).toBe(undefined)
    expect(res.status.value).toBe('pending')
    expect(res.pending.value).toBe(true)

    vi.advanceTimersByTime(1)
    await flushPromises()

    expect(res.data.value).toBe('test')
    expect(res.status.value).toBe('success')
    expect(res.pending.value).toBe(false)

    res.unmount()

    await flushPromises()

    expect(res.data.value).toBe(undefined)
    expect(res.status.value).toBe('idle')
    expect(res.pending.value).toBe(false)

    const res2 = await mountWithAsyncData(route.fullPath,
      async () => {
        await new Promise(resolve => setTimeout(resolve, 1))
        return 'test'
      }, { lazy: true },
    )

    expect(res2.data.value).toBe(undefined)
    expect(res2.status.value).toBe('pending')
    expect(res2.pending.value).toBe(true)

    vi.advanceTimersByTime(1)
    await flushPromises()

    expect(res2.data.value).toBe('test')
    expect(res2.status.value).toBe('success')
    expect(res2.pending.value).toBe(false)

    vi.useRealTimers()
  })

  it('should be refreshable with force and cache', async () => {
    await useAsyncData(uniqueKey, () => Promise.resolve('test'), {
      getCachedData: (key, nuxtApp, ctx) => {
        return ctx.cause
      },
    })
    await refreshNuxtData(uniqueKey)
    await nextTick()
    const data = useNuxtData(uniqueKey)
    expect(data.data.value).toMatchInlineSnapshot('"refresh:hook"')
  })

  it('allows custom access to a cache', async () => {
    const { data } = await useAsyncData(() => Promise.resolve({ val: true }), { getCachedData: () => ({ val: false }) })
    expect(data.value).toMatchInlineSnapshot(`
      {
        "val": false,
      }
    `)
  })

  it('should only call getCachedData once', async () => {
    const getCachedData = vi.fn(() => ({ val: false }))
    const { data } = await useAsyncData(() => Promise.resolve({ val: true }), { getCachedData })
    expect(data.value).toMatchInlineSnapshot(`
      {
        "val": false,
      }
    `)
    expect(getCachedData).toHaveBeenCalledTimes(1)
  })

  it('will use cache on refresh by default', async () => {
    const { data, refresh } = await useAsyncData(() => Promise.resolve('other value'), { getCachedData: () => 'cached' })
    expect(data.value).toBe('cached')
    await refresh()
    expect(data.value).toBe('cached')
  })

  it('getCachedData should receive triggeredBy on initial fetch', async () => {
    const { data } = await useAsyncData(() => Promise.resolve(''), { getCachedData: (key, nuxtApp, ctx) => ctx.cause })
    expect(data.value).toBe('initial')
  })

  it('getCachedData should receive triggeredBy on manual refresh', async () => {
    const { data, refresh } = await useAsyncData(() => Promise.resolve(''), {
      getCachedData: (key, nuxtApp, ctx) => ctx.cause,
    })
    await refresh()
    expect(data.value).toBe('refresh:manual')
  })

  it('getCachedData should receive triggeredBy on watch', async () => {
    const number = ref(0)
    const { data } = await useAsyncData(() => Promise.resolve(''), {
      getCachedData: (key, nuxtApp, ctx) => ctx.cause,
      watch: [number],
    })
    number.value = 1
    await flushPromises()
    expect(data.value).toBe('watch')
  })

  it('should not serve extracted payload data to a watch-triggered refresh', async () => {
    const nuxtApp = useNuxtApp()
    const locale = ref('en')
    const handler = vi.fn(() => Promise.resolve(`data-${locale.value}`))

    const { data } = await useAsyncData(uniqueKey, handler, { watch: [locale] })
    expect(data.value).toBe('data-en')

    nuxtApp.static.data[uniqueKey] = 'stale-from-extracted-payload'

    locale.value = 'fr'
    await nextTick()
    await flushPromises()

    expect(handler).toHaveBeenCalledTimes(2)
    expect(data.value).toBe('data-fr')

    delete nuxtApp.static.data[uniqueKey]
  })

  it('should use default while pending', async () => {
    const promise = useAsyncData(() => Promise.resolve('test'), { default: () => 'default' })
    const { data, pending } = promise

    expect(pending.value).toBe(true)
    expect(data.value).toMatchInlineSnapshot('"default"')

    await promise
    expect(data.value).toMatchInlineSnapshot('"test"')
  })

  it('should use default after reject', async () => {
    const { data } = await useAsyncData(() => Promise.reject(new Error('test')), { default: () => 'default' })
    expect(data.value).toMatchInlineSnapshot('"default"')
  })

  it('should execute the promise function once when dedupe option is "defer" for multiple calls', () => {
    const promiseFn = vi.fn(() => Promise.resolve('test'))
    useAsyncData(uniqueKey, promiseFn, { dedupe: 'defer' })
    useAsyncData(uniqueKey, promiseFn, { dedupe: 'defer' })
    useAsyncData(uniqueKey, promiseFn, { dedupe: 'defer' })

    expect(promiseFn).toHaveBeenCalledTimes(1)
  })

  it('should execute the handler for an inherited object property when dedupe option is "defer"', async () => {
    const promiseFn = vi.fn(() => Promise.resolve('test'))
    const { data } = await useAsyncData('isPrototypeOf', promiseFn, { dedupe: 'defer' })

    expect(promiseFn).toHaveBeenCalledTimes(1)
    expect(data.value).toBe('test')
    clearNuxtData('isPrototypeOf')
  })

  it('should watch params deeply in a non synchronous way', async () => {
    const foo = ref('foo')
    const baz = ref('baz')
    const locale = ref('en')

    type Params = { deep: { baz: string }, foo?: string, locale?: string }
    const params = reactive<Params>({ deep: { baz: 'baz' } })

    watch(foo, (foo) => {
      params.foo = foo
      params.locale = locale.value
    }, { immediate: true })

    watch(baz, (baz) => {
      params.deep.baz = baz
    }, { immediate: true })

    const requestHistory: Array<Record<string, unknown>> = []

    // 1. first request
    await useAsyncData(uniqueKey, async () => {
      requestHistory.push(JSON.parse(JSON.stringify(params)))
      await Promise.resolve()
    }, { watch: [params] })

    // 2. second request
    foo.value = 'bar'
    locale.value = 'fr'
    // We need to wait for the debounce 0
    await new Promise(resolve => setTimeout(resolve, 5))

    // 3. third request
    baz.value = 'bar'
    await nextTick()

    expect(requestHistory).toEqual([
      {
        deep: { baz: 'baz' },
        foo: 'foo',
        locale: 'en',
      },
      {
        deep: { baz: 'baz' },
        foo: 'bar',
        locale: 'fr',
      },
      {
        deep: { baz: 'bar' },
        foo: 'bar',
        locale: 'fr',
      },
    ])
  })

  it('should execute the promise function multiple times when dedupe option is not specified for multiple calls', () => {
    const promiseFn = vi.fn(() => Promise.resolve('test'))
    useAsyncData(uniqueKey, promiseFn)
    useAsyncData(uniqueKey, promiseFn)
    useAsyncData(uniqueKey, promiseFn)

    expect(promiseFn).toHaveBeenCalledTimes(3)
  })

  it('should execute the promise function as per dedupe option when different dedupe options are used for multiple calls', () => {
    const promiseFn = vi.fn(() => Promise.resolve('test'))
    useAsyncData(uniqueKey, promiseFn, { dedupe: 'defer' })
    useAsyncData(uniqueKey, promiseFn)
    useAsyncData(uniqueKey, promiseFn, { dedupe: 'defer' })

    expect(promiseFn).toHaveBeenCalledTimes(2)
  })

  it('should only refresh asyncdata once when watched dependency is updated', async () => {
    const promiseFn = vi.fn(() => Promise.resolve('test'))
    const route = ref('/')
    const component = defineComponent({
      setup () {
        const { data } = useAsyncData(uniqueKey, promiseFn, { watch: [route] })
        return () => h('div', [data.value])
      },
    })

    await mountSuspended(component)
    expect(promiseFn).toHaveBeenCalledTimes(1)

    await mountSuspended(component)
    expect(promiseFn).toHaveBeenCalledTimes(1)

    route.value = '/about'
    await nextTick()
    expect(promiseFn).toHaveBeenCalledTimes(2)
  })

  it('should resolve to latest value when watched dependency is rapidly updated', async () => {
    const route = ref('/')
    const promiseFn = vi.fn(() => Promise.resolve(route.value))
    const component = defineComponent({
      setup () {
        const { data } = useAsyncData(uniqueKey, promiseFn, { watch: [route] })
        return () => h('div', [data.value])
      },
    })

    await mountSuspended(component)

    await mountSuspended(component)

    const c = await mountSuspended(component)

    for (let i = 0; i < 20; i++) {
      route.value = `/about/${i}`
      if (i % 7 === 0) {
        await nextTick()
      }
    }
    await vi.waitFor(() => {
      expect(c.html()).toBe('<div>/about/19</div>')
    })
  })

  it('should cancel a pending request when a watched dependency changes again, with dedupe: cancel', async () => {
    const route = ref('/')
    const pending: Record<string, (value: string) => void> = {}
    const promiseFn = vi.fn(() => {
      const path = route.value
      return new Promise<string>(resolve => (pending[path] = resolve))
    })
    const component = defineComponent({
      setup () {
        const { data } = useAsyncData(uniqueKey, promiseFn, { watch: [route], dedupe: 'cancel', immediate: false })
        return () => h('div', [data.value])
      },
    })

    const c = await mountSuspended(component)

    route.value = '/a'
    await flushPromises()
    expect(promiseFn).toHaveBeenCalledTimes(1)

    // changed again while the request for '/a' is pending: the request for '/b' is made at once
    route.value = '/b'
    await flushPromises()
    expect(promiseFn).toHaveBeenCalledTimes(2)

    // the cancelled request for '/a' settles first, and its data is never committed
    pending['/a']!('/a')
    await flushPromises()
    expect(c.text()).toBe('')

    pending['/b']!('/b')
    await flushPromises()
    expect(c.text()).toBe('/b')
  })

  it('should refresh after a pending request when a defer watcher shares a flush with a cancel watcher', async () => {
    const a = ref('a0')
    const b = ref('b0')
    const pending: Record<string, (value: string) => void> = {}
    const promiseFn = vi.fn(() => {
      const value = `${a.value}:${b.value}`
      return new Promise<string>(resolve => (pending[value] = resolve))
    })
    const component = defineComponent({
      setup () {
        const { data } = useAsyncData(uniqueKey, promiseFn, { watch: [a], dedupe: 'cancel', immediate: false })
        useAsyncData(uniqueKey, promiseFn, { watch: [b], dedupe: 'defer', immediate: false })
        return () => h('div', [data.value])
      },
    })

    const c = await mountSuspended(component)

    a.value = 'a1'
    await flushPromises()
    expect(promiseFn).toHaveBeenCalledTimes(1)

    a.value = 'a2'
    b.value = 'b2'
    await flushPromises()
    expect(promiseFn).toHaveBeenCalledTimes(1)

    pending['a1:b0']!('a1:b0')
    await flushPromises()
    expect(promiseFn).toHaveBeenCalledTimes(2)

    pending['a2:b2']!('a2:b2')
    await flushPromises()
    expect(c.text()).toBe('a2:b2')
  })

  it('should await the replacement when a watched request changes during an async transform', async () => {
    const route = ref('/a')
    const pending: Record<string, (value: string) => void> = {}
    const transform = vi.fn((value: string) => new Promise<string>(resolve => (pending[value] = resolve)))
    const c = await mountWithAsyncData(uniqueKey, () => Promise.resolve(route.value), {
      watch: [route], dedupe: 'cancel', immediate: false, transform,
    })
    const resolved = { first: false, deferred: false }

    const first = c.execute().then(() => { resolved.first = true })
    await flushPromises()
    expect(transform).toHaveBeenCalledTimes(1)

    const deferred = c.execute({ dedupe: 'defer' }).then(() => { resolved.deferred = true })
    route.value = '/b'
    await flushPromises()
    expect(transform).toHaveBeenCalledTimes(2)

    pending['/a']!('/a')
    await flushPromises()
    expect(c.data.value).toBeUndefined()
    expect(useNuxtApp().payload.data[uniqueKey]).toBeUndefined()
    expect(c.status.value).toBe('pending')
    expect(resolved).toEqual({ first: false, deferred: false })

    pending['/b']!('/b')
    await Promise.all([first, deferred])
    expect(c.data.value).toBe('/b')
    expect(useNuxtApp().payload.data[uniqueKey]).toBe('/b')
    expect(c.status.value).toBe('success')
  })

  it.each(['resolve', 'reject'] as const)('should settle superseded callers before the old transform can %s', async (outcome) => {
    const route = ref('/a')
    const pending: Record<string, { resolve: (value: string) => void, reject: (error: Error) => void }> = {}
    const transform = vi.fn((value: string) => new Promise<string>((resolve, reject) => (pending[value] = { resolve, reject })))
    const c = await mountWithAsyncData(uniqueKey, () => Promise.resolve(route.value), {
      watch: [route], dedupe: 'cancel', immediate: false, transform,
    })
    const resolved = { first: false, deferred: false }

    const first = c.execute().then(() => { resolved.first = true })
    await flushPromises()
    onTestFinished(() => pending['/a']!.resolve('/a'))
    const deferred = c.execute({ dedupe: 'defer' }).then(() => { resolved.deferred = true })
    route.value = '/b'
    await flushPromises()

    pending['/b']!.resolve('/b')
    await flushPromises()
    expect(resolved).toEqual({ first: true, deferred: true })
    expect(c.data.value).toBe('/b')

    if (outcome === 'resolve') {
      pending['/a']!.resolve('/a')
    } else {
      pending['/a']!.reject(new Error('stale transform failed'))
    }
    await Promise.all([first, deferred])
    await flushPromises()
    expect(c.data.value).toBe('/b')
    expect(c.error.value).toBeUndefined()
    expect(c.status.value).toBe('success')
  })

  it('should settle an aborted execute without waiting for its async transform', async () => {
    const controller = new AbortController()
    let finishTransform!: (value: string) => void
    const c = await mountWithAsyncData(uniqueKey, () => Promise.resolve('stale'), {
      immediate: false,
      transform: () => new Promise<string>(resolve => (finishTransform = resolve)),
    })
    let resolved = false
    const request = c.execute({ signal: controller.signal }).then(() => { resolved = true })
    await flushPromises()
    onTestFinished(() => finishTransform('stale'))

    controller.abort(new DOMException('test abort', 'AbortError'))
    await flushPromises()
    expect(resolved).toBe(true)
    expect(c.status.value).toBe('idle')

    finishTransform('stale')
    await request
    expect(c.data.value).toBeUndefined()
    expect(c.status.value).toBe('idle')
  })

  it('should preserve cleared state when an async transform finishes', async () => {
    let finishTransform!: (value: string) => void
    const c = await mountWithAsyncData(uniqueKey, () => Promise.resolve('stale'), {
      immediate: false,
      transform: () => new Promise<string>(resolve => (finishTransform = resolve)),
    })

    const request = c.execute()
    await flushPromises()
    c.clear()
    finishTransform('stale')
    await request

    expect(c.data.value).toBeUndefined()
    expect(useNuxtApp().payload.data[uniqueKey]).toBeUndefined()
    expect(c.status.value).toBe('idle')
  })

  it('should batch watched dependency updates cascading within the same flush into a single refresh', async () => {
    const a = ref(0)
    const b = ref(0)
    const promiseFn = vi.fn(() => Promise.resolve(`${a.value}-${b.value}`))
    const component = defineComponent({
      setup () {
        const { data } = useAsyncData(uniqueKey, promiseFn, { watch: [a, b] })
        // registered after useAsyncData, so it runs after the params watcher within the same flush
        watch(a, val => (b.value = val))
        return () => h('div', [data.value])
      },
    })

    const c = await mountSuspended(component)
    expect(promiseFn).toHaveBeenCalledTimes(1)

    a.value = 1
    await nextTick()

    // the fetch is deferred to the post-flush, so it observes the cascaded update of `b`
    expect(promiseFn).toHaveBeenCalledTimes(2)
    await vi.waitFor(() => {
      expect(c.html()).toBe('<div>1-1</div>')
    })
  })

  it('should work correctly with nested components accessing the same asyncData', async () => {
    const useCustomData = () => useAsyncData(uniqueKey, async () => {
      await Promise.resolve()
      return 'value'
    })

    const ChildComponent = defineComponent({
      setup () {
        const { data } = useCustomData()
        return () => h('div', ['Child ' + data.value])
      },
    })

    const ParentComponent = defineComponent({
      async setup () {
        const { data, pending } = await useCustomData()
        return () => h('div', [
          'Parent ' + data.value,
          h('br'),
          pending.value ? ' loading ... ' : h(ChildComponent),
        ])
      },
    })

    const wrapper = await mountSuspended(ParentComponent)
    await nextTick()
    await flushPromises()

    expect(wrapper.html()).not.toContain('loading')
  })

  const key = ref()
  const cases = [
    { name: 'ref', getter: key },
    { name: 'getter', getter: () => key.value },
  ]

  it.each(cases)('should work with keys computed from $name', async ({ name, getter }) => {
    const firstKey = `${name}-firstKey`
    const secondKey = `${name}-secondKey`
    key.value = firstKey

    const promiseFn = vi.fn(() => Promise.resolve(key.value))
    const component = defineComponent({
      setup () {
        const { data } = useAsyncData(getter, promiseFn)
        return () => h('div', [data.value])
      },
    })

    const comp = await mountSuspended(component)
    expect(promiseFn).toHaveBeenCalledTimes(1)

    key.value = secondKey
    await flushPromises()
    expect(promiseFn).toHaveBeenCalledTimes(2)

    expect(useNuxtData(firstKey).data.value).toBeUndefined()
    expect(useNuxtData(secondKey).data.value).toBe(secondKey)

    expect(useNuxtApp()._asyncData[firstKey]).toBeUndefined()
    expect(useNuxtApp()._asyncData[secondKey]!.data.value).toBe(secondKey)

    comp.unmount()
  })

  it('should work with static string key and sync data with useNuxtData', async () => {
    const staticKey = 'static-key-no-watcher'
    const promiseFn = vi.fn(() => Promise.resolve('ok'))
    const { data } = await useAsyncData(staticKey, promiseFn)
    expect(data.value).toBe('ok')
    expect(promiseFn).toHaveBeenCalledTimes(1)
    expect(useNuxtData(staticKey).data.value).toBe('ok')
  })

  it('should migrate container and re-fetch when reactive key changes', async () => {
    const keyRef = ref('reactive-a')
    const promiseFn = vi.fn(() => Promise.resolve(keyRef.value))
    const component = defineComponent({
      setup () {
        const { data } = useAsyncData(keyRef, promiseFn)
        return () => h('div', [data.value])
      },
    })
    const comp = await mountSuspended(component)
    expect(promiseFn).toHaveBeenCalledTimes(1)
    expect(comp.text()).toBe('reactive-a')

    keyRef.value = 'reactive-b'
    await flushPromises()
    expect(promiseFn).toHaveBeenCalledTimes(2)
    expect(comp.text()).toBe('reactive-b')
    expect(useNuxtApp()._asyncData['reactive-b']!.data.value).toBe('reactive-b')

    comp.unmount()
  })

  it('should clear memory when last component using asyncData is unmounted', async () => {
    const key = 'several'
    const promiseFn = vi.fn(() => Promise.resolve('test'))
    const component = defineComponent({
      setup () {
        const { data } = useAsyncData(key, promiseFn)
        return () => h('div', [data.value])
      },
    })
    const getData = async () => {
      const component = await mountSuspended(defineComponent({
        setup () {
          const { data } = useNuxtData(key)
          return () => data.value === undefined ? 'undefined' : data.value
        },
      }))
      try {
        return component.html({ raw: true })
      } finally {
        component.unmount()
      }
    }

    const comp1 = await mountSuspended(component)
    expect(promiseFn).toHaveBeenCalledTimes(1)

    const comp2 = await mountSuspended(component)
    expect(promiseFn).toHaveBeenCalledTimes(1)

    comp1.unmount()
    await nextTick()
    expect(await getData()).toMatchInlineSnapshot('"test"')

    comp2.unmount()
    await nextTick()
    expect(await getData()).toBe('undefined')
  })

  it('should remain reactive after being reinitialised', async () => {
    const promiseFn = vi.fn((value: string) => Promise.resolve(value))
    const component = (value: string) => defineComponent({
      setup () {
        const { data } = useAsyncData('fixed', () => promiseFn(value))
        return () => h('div', [data.value])
      },
    })

    const comp1 = await mountSuspended(component('first'))
    expect(promiseFn).toHaveBeenCalledTimes(1)
    comp1.unmount()

    const comp2 = await mountSuspended(component('second'))
    expect(promiseFn).toHaveBeenCalledTimes(2)
    expect(promiseFn).toHaveBeenLastCalledWith('second')
    expect(comp2.html()).toMatchInlineSnapshot(`"<div>second</div>"`)
  })

  // https://github.com/nuxt/nuxt/issues/35322
  it('should not leave a new subscriber stuck at idle when the previous subscriber unregisters during an in-flight deferred request', async () => {
    const key = `stranded-idle-${++counter}`

    let resolveHandler: ((value: string) => void) | undefined
    const promiseFn = vi.fn(() => new Promise<string>((resolve) => {
      resolveHandler = resolve
    }))

    const scopeA = effectScope()
    let resultA!: ReturnType<typeof useAsyncData>
    scopeA.run(() => {
      resultA = useAsyncData(key, promiseFn, { dedupe: 'defer', immediate: true })
    })

    const nuxtApp = useNuxtApp()
    expect(promiseFn).toHaveBeenCalledTimes(1)
    expect(nuxtApp._asyncDataPromises[key]).toBeDefined()
    expect(nuxtApp._asyncData[key]!.status.value).toBe('pending')

    scopeA.stop()

    const scopeB = effectScope()
    let resultB!: ReturnType<typeof useAsyncData>
    scopeB.run(() => {
      resultB = useAsyncData(key, promiseFn, { dedupe: 'defer', immediate: true })
    })

    expect(nuxtApp._asyncData[key]!._init).toBe(true)

    resolveHandler!('resolved')
    await flushPromises()
    await nextTick()
    await flushPromises()

    expect(nuxtApp._asyncData[key]!.status.value).toBe('success')
    expect(nuxtApp._asyncData[key]!.data.value).toBe('resolved')
    expect(resultB.status.value).toBe('success')
    expect(resultB.data.value).toBe('resolved')

    resultA.clear()
    scopeB.stop()
  })

  it('should not reset a newer entry when a `useNuxtData` consumer of an old entry is disposed', async () => {
    const key = `stale-nuxt-data-${++counter}`
    const nuxtApp = useNuxtApp()

    // a page loads the key and is left, so its entry is taken off
    const firstPage = effectScope()
    await firstPage.run(() => useAsyncData(key, () => Promise.resolve('first')))
    firstPage.stop()
    await nextTick()

    // the next page only reads the key and keeps the old entry
    const readingPage = effectScope()
    readingPage.run(() => useNuxtData(key))

    // the first page opens again before the reading page is disposed
    let resolveHandler: ((value: string) => void) | undefined
    const secondPage = effectScope()
    let result!: ReturnType<typeof useAsyncData>
    secondPage.run(() => {
      result = useAsyncData(key, () => new Promise<string>((resolve) => {
        resolveHandler = resolve
      }))
    })

    readingPage.stop()
    await nextTick()

    resolveHandler!('second')
    await flushPromises()

    expect(nuxtApp._asyncData[key]!._init).toBe(true)
    expect(result.status.value).toBe('success')
    expect(result.data.value).toBe('second')

    secondPage.stop()
  })

  it('should remove purged entries from `nuxtApp._asyncData`', async () => {
    const key = `purged-entry-${++counter}`
    const nuxtApp = useNuxtApp()

    const page = effectScope()
    const result = await page.run(() => useAsyncData(key, () => Promise.resolve('value')))!
    expect(nuxtApp._asyncData[key]).toBeDefined()

    page.stop()
    await nextTick()

    expect(key in nuxtApp._asyncData).toBe(false)
    expect(result.data.value).toBeUndefined()
    expect(result.status.value).toBe('idle')
    expect(result.pending.value).toBe(false)
  })

  it('should keep the entry in `nuxtApp._asyncData` until `useNuxtData` releases it', async () => {
    const key = `purged-entry-nuxt-data-${++counter}`
    const nuxtApp = useNuxtApp()

    const page = effectScope()
    await page.run(() => useAsyncData(key, () => Promise.resolve('value')))
    const reader = effectScope()
    const { data } = reader.run(() => useNuxtData(key))!

    page.stop()
    await nextTick()
    expect(nuxtApp._asyncData[key]).toBeDefined()
    expect(data.value).toBe('value')

    reader.stop()
    await nextTick()
    expect(key in nuxtApp._asyncData).toBe(false)
  })

  it('should not purge an entry picked up by `useNuxtData` before the purge runs', async () => {
    const key = `purged-entry-late-nuxt-data-${++counter}`
    const nuxtApp = useNuxtApp()

    const page = effectScope()
    await page.run(() => useAsyncData(key, () => Promise.resolve('value')))
    page.stop()

    const reader = effectScope()
    const { data } = reader.run(() => useNuxtData(key))!
    await nextTick()
    expect(data.value).toBe('value')
    expect(nuxtApp._asyncData[key]).toBeDefined()

    reader.stop()
    await nextTick()
    expect(key in nuxtApp._asyncData).toBe(false)
    expect(key in nuxtApp.payload.data).toBe(false)
  })

  it('should not purge a newer entry for the same key from an older entry', async () => {
    const key = `purged-entry-replaced-${++counter}`
    const nuxtApp = useNuxtApp()

    const firstPage = effectScope()
    firstPage.run(() => useAsyncData(key, () => Promise.resolve('first')))
    firstPage.stop()

    const secondPage = effectScope()
    const second = secondPage.run(() => useAsyncData(key, () => Promise.resolve('second')))!
    second.data.value = 'second'
    secondPage.stop()

    const reader = effectScope()
    const { data } = reader.run(() => useNuxtData(key))!
    await nextTick()
    expect(data.value).toBe('second')
    expect(nuxtApp._asyncData[key]).toBeDefined()

    reader.stop()
    await nextTick()
    expect(key in nuxtApp._asyncData).toBe(false)
  })

  it('should not refresh a released entry kept alive by `useNuxtData`', async () => {
    const handler = vi.fn(() => Promise.resolve('value'))

    const page = effectScope()
    await page.run(() => useAsyncData(uniqueKey, handler))
    page.stop()
    const reader = effectScope()
    reader.run(() => useNuxtData(uniqueKey))
    const nextPage = effectScope()
    await nextPage.run(() => useAsyncData(uniqueKey, handler))

    handler.mockClear()
    await refreshNuxtData(uniqueKey)
    expect(handler).toHaveBeenCalledTimes(1)

    reader.stop()
    nextPage.stop()
    clearNuxtData(uniqueKey)
  })

  it('should only refresh an entry rebuilt by `refresh()` once it has a subscriber', async () => {
    const handler = vi.fn(() => Promise.resolve('value'))

    const page = effectScope()
    const { refresh } = await page.run(() => useAsyncData(uniqueKey, handler))!
    page.stop()
    await flushPromises()
    await refresh()

    handler.mockClear()
    await refreshNuxtData(uniqueKey)
    expect(handler).not.toHaveBeenCalled()

    const nextPage = effectScope()
    await nextPage.run(() => useAsyncData(uniqueKey, handler))
    handler.mockClear()
    await refreshNuxtData(uniqueKey)
    expect(handler).toHaveBeenCalledTimes(1)

    nextPage.stop()
    clearNuxtData(uniqueKey)
  })

  it('should not add a key to the payload when reading data that has not been fetched', () => {
    const nuxtApp = useNuxtApp()

    const { data } = useNuxtData(uniqueKey)
    expect(Object.keys(nuxtApp.payload.data)).not.toContain(uniqueKey)
    expect(data.value).toBeUndefined()

    const seen: unknown[] = []
    const stop = watchSyncEffect(() => { seen.push(data.value) })
    nuxtApp.payload.data[uniqueKey] = 'arrived'
    expect(seen).toEqual([undefined, 'arrived'])

    stop()
    clearNuxtData(uniqueKey)
  })

  it('should run middleware around the handler on every execution', async () => {
    const calls: string[] = []
    const { data, refresh } = await useAsyncData(uniqueKey, () => {
      calls.push('handler')
      return Promise.resolve('value')
    }, {
      middleware: [
        async (next, { signal }) => {
          calls.push(`outer:${signal instanceof AbortSignal}`)
          return (await next()) + '!'
        },
        (next) => {
          calls.push('inner')
          return next()
        },
      ],
    })

    expect(data.value).toBe('value!')
    expect(calls).toEqual(['outer:true', 'inner', 'handler'])

    await refresh()
    expect(calls).toEqual(['outer:true', 'inner', 'handler', 'outer:true', 'inner', 'handler'])
  })

  it('should surface an error thrown by middleware without running the handler', async () => {
    const handler = vi.fn(() => Promise.resolve('value'))
    const { data, error, status } = await useAsyncData(uniqueKey, handler, {
      middleware: [() => { throw new Error('blocked') }],
    })

    expect(handler).not.toHaveBeenCalled()
    expect(data.value).toBeUndefined()
    expect(error.value?.message).toBe('blocked')
    expect(status.value).toBe('error')
  })

  it('should abort the in-flight request when the last subscriber unmounts', () => {
    const key = `abort-on-unmount-${++counter}`

    let capturedSignal: AbortSignal | undefined
    const promiseFn = vi.fn((_nuxtApp, { signal }: { signal: AbortSignal }) => {
      capturedSignal = signal
      return new Promise<string>(() => {})
    })

    const scope = effectScope()
    scope.run(() => {
      useAsyncData(key, promiseFn, { dedupe: 'defer', immediate: true })
    })

    const nuxtApp = useNuxtApp()
    expect(promiseFn).toHaveBeenCalledTimes(1)
    expect(capturedSignal).toBeDefined()
    expect(capturedSignal!.aborted).toBe(false)
    expect(nuxtApp._asyncDataPromises[key]).toBeDefined()

    scope.stop()

    expect(capturedSignal!.aborted).toBe(true)
    expect(nuxtApp._asyncDataPromises[key]).toBeUndefined()
  })

  it('should settle status when unmounting mid-fetch with custom getCachedData', async () => {
    const key = `settle-on-unmount-${++counter}`
    const nuxtApp = useNuxtApp()
    const scope = effectScope()
    let res!: ReturnType<typeof useAsyncData>
    scope.run(() => {
      res = useAsyncData(key, () => new Promise<string>(() => {}), { getCachedData: () => undefined })
    })
    expect(res.status.value).toBe('pending')
    scope.stop()
    await nextTick()
    await nextTick()
    expect(res.status.value).toBe('idle')
    expect(res.pending.value).toBe(false)
    expect(nuxtApp._asyncData[key]?.status.value).toBe('idle')
  })

  it('should be synced with useNuxtData', async () => {
    const { data: nuxtData } = useNuxtData('nuxtdata-sync')
    const promise = useAsyncData('nuxtdata-sync', () => Promise.resolve('test'), { default: () => 'default' })
    const { data: fetchData } = promise

    expect(fetchData.value).toMatchInlineSnapshot('"default"')

    nuxtData.value = 'before-fetch'
    expect(fetchData.value).toMatchInlineSnapshot('"before-fetch"')

    await promise
    expect(fetchData.value).toMatchInlineSnapshot('"test"')
    expect(nuxtData.value).toMatchInlineSnapshot('"test"')

    nuxtData.value = 'new value'
    expect(fetchData.value).toMatchInlineSnapshot('"new value"')
    fetchData.value = 'another value'
    expect(nuxtData.value).toMatchInlineSnapshot('"another value"')
  })

  it('should work when used in a Transition', async () => {
    const id = ref('foo')
    const ComponentWithAsyncData = defineComponent({
      props: { id: String },
      async setup (props) {
        const { data } = await useAsyncData(`quote:${props.id}`, () => Promise.resolve({ content: props.id }))
        return () => h('div', data.value?.content)
      },
    })
    const ComponentWithTransition = defineComponent({
      setup: () => () => h(Transition, { name: 'test' }, {
        default: () => h(ComponentWithAsyncData, { id: id.value, key: id.value }),
      }),
    })
    async function setTo (newId: string) {
      id.value = newId
      for (let i = 0; i < 5; i++) {
        await nextTick()
        await flushPromises()
      }
    }

    const wrapper = await mountSuspended(ComponentWithTransition, { global: { stubs: { transition: false } } })
    await setTo('foo')
    expect(wrapper.html()).toMatchInlineSnapshot(`"<div>foo</div>"`)

    await setTo('bar')
    expect(wrapper.html()).toMatchInlineSnapshot(`"<div class="">bar</div>"`)

    await setTo('foo')
    expect(wrapper.html()).toMatchInlineSnapshot(`"<div class="">foo</div>"`)
  })

  it('duplicate calls are not made after first call has finished', async () => {
    const handler = vi.fn(() => Promise.resolve('hello'))
    const getCachedData = vi.fn((key: string, nuxtApp: NuxtApp) => {
      return nuxtApp.payload.data[key]
    })

    function testAsyncData () {
      return useAsyncData(uniqueKey, handler, {
        getCachedData,
      })
    }

    const { status, data } = await testAsyncData()
    expect(status.value).toBe('success')
    expect(data.value).toBe('hello')
    expect(handler).toHaveBeenCalledTimes(1)
    expect.soft(getCachedData).toHaveBeenCalledTimes(1)

    const { status: status2, data: data2 } = testAsyncData()
    expect.soft(handler).toHaveBeenCalledTimes(1)
    expect.soft(getCachedData).toHaveBeenCalledTimes(1)
    expect.soft(data.value).toBe('hello')
    expect.soft(data2.value).toBe('hello')
    expect.soft(status.value).toBe('success')
    expect.soft(status2.value).toBe('success')

    await flushPromises()
    await nextTick()
    await flushPromises()

    expect.soft(handler).toHaveBeenCalledTimes(1)
    expect.soft(getCachedData).toHaveBeenCalledTimes(1)
  })

  it('should not execute if immediate is false and only the key changes', async () => {
    const promiseFn = vi.fn(() => Promise.resolve('test'))
    const key = shallowRef('a')
    const { status } = useAsyncData(key, promiseFn, { immediate: false })

    expect.soft(status.value).toBe('idle')
    expect.soft(promiseFn).toHaveBeenCalledTimes(0)

    key.value += 'a'
    await nextTick()
    expect.soft(status.value).toBe('idle')
    expect.soft(promiseFn).toHaveBeenCalledTimes(0)
  })

  it('should pick values from data', async () => {
    const { data } = await useAsyncData(() => Promise.resolve({ a: 1, b: 2 }), { pick: ['a'] })
    expect(data.value).toStrictEqual({ a: 1 })
  })

  it('should transform data', async () => {
    const { data } = await useAsyncData(() => Promise.resolve({ a: 1, b: 2 }), { transform: data => ({ c: data.a }) })
    expect(data.value).toStrictEqual({ c: 1 })
  })

  it('should use default value with lazy', async () => {
    vi.useFakeTimers()

    const { data, pending } = useLazyAsyncData(() => new Promise(resolve => setTimeout(() => resolve('test'), 10)), { default: () => 'default' })
    expect(pending.value).toBe(true)
    expect(data.value).toBe('default')

    vi.advanceTimersByTime(10)
    await flushPromises()

    expect(data.value).toBe('test')

    vi.useRealTimers()
  })

  it('should resolve immediately when awaiting useLazyAsyncData outside of component setup', async () => {
    vi.useFakeTimers()

    const promiseFn = vi.fn(() => new Promise(resolve => setTimeout(() => resolve('test'), 10)))
    const { data, status } = await useLazyAsyncData(uniqueKey, promiseFn)
    expect(promiseFn).toHaveBeenCalledTimes(1)
    expect(data.value).toBe(undefined)
    expect(status.value).toBe('pending')

    vi.advanceTimersByTime(10)
    await flushPromises()

    expect(data.value).toBe('test')
    expect(status.value).toBe('success')

    vi.useRealTimers()
  })

  it('should not execute with immediate: false and be executable', async () => {
    const promiseFn = vi.fn(() => Promise.resolve('test'))
    const { data, status, execute } = useAsyncData(promiseFn, { immediate: false })
    expect(data.value).toBe(undefined)
    expect(status.value).toBe('idle')
    expect(promiseFn).toHaveBeenCalledTimes(0)
    await execute()
    expect(data.value).toBe('test')
    expect(status.value).toBe('success')
    expect(promiseFn).toHaveBeenCalledTimes(1)
  })

  it('should handle being passed to watch', async () => {
    const q = ref<null | string>('test')
    const promiseFn = vi.fn(() => Promise.resolve('test'))
    const { execute } = useAsyncData(promiseFn, { immediate: false })
    expect(promiseFn).toHaveBeenCalledTimes(0)

    // @ts-expect-error type is not valid
    watch(q, execute)

    expect(promiseFn).toHaveBeenCalledTimes(0)

    q.value = null
    await nextTick()
    await flushPromises()
    expect(promiseFn).toHaveBeenCalledTimes(1)
  })

  it('should not refetch on the client when hydrating', () => {
    useNuxtData(uniqueKey).data.value = 'server-renderered'
    useNuxtApp().isHydrating = true
    const { data, status } = useAsyncData(uniqueKey, () => Promise.resolve('test'))
    expect(data.value).toBe('server-renderered')
    expect(status.value).toBe('success')
    useNuxtApp().isHydrating = false
  })

  // https://github.com/nuxt/nuxt/issues/36111
  describe('hydration', () => {
    let previousHydrating: boolean
    let previousServerRendered: boolean

    beforeEach(() => {
      const nuxtApp = useNuxtApp()
      previousHydrating = nuxtApp.isHydrating!
      previousServerRendered = nuxtApp.payload.serverRendered!
      nuxtApp.isHydrating = true
      nuxtApp.payload.serverRendered = true
    })

    afterEach(() => {
      const nuxtApp = useNuxtApp()
      nuxtApp.isHydrating = previousHydrating
      nuxtApp.payload.serverRendered = previousServerRendered
    })

    /** Records what an `await useAsyncData()` within component setup sees at first synchronous use. */
    async function mountAwaitingAsyncData (...args: any[]) {
      const observed: { status?: string, data?: unknown } = {}
      const wrapper = await mountSuspended(defineComponent({
        async setup () {
          const { data, status } = await useAsyncData(...args as [any])
          observed.status = status.value
          observed.data = data.value
          return () => h('div')
        },
      }))
      return { wrapper, observed }
    }

    it('should reuse the payload without fetching when the server rendered the key', async () => {
      useNuxtApp().payload.data[uniqueKey] = 'server'
      const promiseFn = vi.fn(() => Promise.resolve('client'))

      const { wrapper, observed } = await mountAwaitingAsyncData(uniqueKey, promiseFn)

      expect(observed).toMatchObject({ status: 'success', data: 'server' })
      expect(promiseFn).not.toHaveBeenCalled()
      wrapper.unmount()
    })

    it('should reuse a cached value without fetching when there is no payload entry', async () => {
      const promiseFn = vi.fn(() => Promise.resolve('client'))
      const getCachedData = vi.fn(() => 'cached')

      const { wrapper, observed } = await mountAwaitingAsyncData(uniqueKey, promiseFn, { getCachedData })

      expect(observed).toMatchObject({ status: 'success', data: 'cached' })
      expect(promiseFn).not.toHaveBeenCalled()
      wrapper.unmount()
    })

    it('should fetch before resolving when there is no payload entry for the key', async () => {
      const promiseFn = vi.fn(() => Promise.resolve('client'))

      const { wrapper, observed } = await mountAwaitingAsyncData(uniqueKey, promiseFn)

      expect(observed).toMatchObject({ status: 'success', data: 'client' })
      expect(promiseFn).toHaveBeenCalledTimes(1)
      wrapper.unmount()
    })

    it('should fetch before resolving when the key is an inherited object property', async () => {
      const promiseFn = vi.fn(() => Promise.resolve('client'))

      const { wrapper, observed } = await mountAwaitingAsyncData('toString', promiseFn)

      expect(observed).toMatchObject({ status: 'success', data: 'client' })
      expect(promiseFn).toHaveBeenCalledTimes(1)
      wrapper.unmount()
      clearNuxtData('toString')
    })

    it('should fetch before resolving when a default is set but there is no payload entry for the key', async () => {
      const promiseFn = vi.fn(() => Promise.resolve('client'))

      const { wrapper, observed } = await mountAwaitingAsyncData(uniqueKey, promiseFn, { default: () => null })

      expect(observed).toMatchObject({ status: 'success', data: 'client' })
      expect(promiseFn).toHaveBeenCalledTimes(1)
      wrapper.unmount()
    })

    it('should still defer the fetch to mount for `server: false`', async () => {
      const promiseFn = vi.fn(() => Promise.resolve('client'))

      const { wrapper, observed } = await mountAwaitingAsyncData(uniqueKey, promiseFn, { server: false })

      expect(observed).toMatchObject({ status: 'idle', data: undefined })
      await flushPromises()
      expect(promiseFn).toHaveBeenCalledTimes(1)
      wrapper.unmount()
    })

    it('should still defer the fetch to mount for `lazy: true`', async () => {
      const promiseFn = vi.fn(() => Promise.resolve('client'))

      const { wrapper, observed } = await mountAwaitingAsyncData(uniqueKey, promiseFn, { lazy: true })

      expect(observed).toMatchObject({ status: 'idle', data: undefined })
      await flushPromises()
      expect(promiseFn).toHaveBeenCalledTimes(1)
      wrapper.unmount()
    })

    it('should fetch when custom `getCachedData` returns undefined even with a default value and server payload', async () => {
      useNuxtApp().payload.data[uniqueKey] = 'server'
      const promiseFn = vi.fn(() => Promise.resolve('client'))

      const { wrapper, observed } = await mountAwaitingAsyncData(uniqueKey, promiseFn, {
        default: () => 'fallback',
        getCachedData: () => undefined,
      })

      expect(observed).toMatchObject({ status: 'idle', data: 'fallback' })
      await flushPromises()
      expect(promiseFn).toHaveBeenCalledTimes(1)
      expect(useNuxtData(uniqueKey).data.value).toBe('client')
      wrapper.unmount()
    })

    it('should expose `nuxtApp.isHydrating` to custom `getCachedData` during delayed component hydration', () => {
      const nuxtApp = useNuxtApp()
      nuxtApp.isHydrating = false
      nuxtApp.payload.data[uniqueKey] = 'server'
      const promiseFn = vi.fn(() => Promise.resolve('client'))
      const seenHydrating: Array<boolean | undefined> = []

      const observed: { status?: string, data?: unknown } = {}
      const container = document.createElement('div')
      container.innerHTML = '<div>server</div>'
      const app = createSSRApp(defineComponent({
        setup () {
          const { data, status } = useAsyncData(uniqueKey, promiseFn, {
            default: () => 'fallback',
            getCachedData: (key, app) => {
              seenHydrating.push(app.isHydrating)
              return app.isHydrating ? app.payload.data[key] : undefined
            },
          })
          observed.status = status.value
          observed.data = data.value
          return () => h('div', data.value)
        },
      }))

      nuxtApp.runWithContext(() => app.mount(container))
      onTestFinished(() => app.unmount())

      expect(seenHydrating).toEqual([true])
      expect(nuxtApp.isHydrating).toBe(false)
      expect(observed).toMatchObject({ status: 'success', data: 'server' })
      expect(promiseFn).not.toHaveBeenCalled()
    })

    it('should reuse payload when a reactive key changes during delayed component hydration', () => {
      const nuxtApp = useNuxtApp()
      nuxtApp.isHydrating = false
      const firstKey = `${uniqueKey}-first`
      const secondKey = `${uniqueKey}-second`
      nuxtApp.payload.data[firstKey] = 'server-first'
      nuxtApp.payload.data[secondKey] = 'server-second'
      const promiseFn = vi.fn(() => Promise.resolve('client'))

      let observedData: unknown
      const container = document.createElement('div')
      container.innerHTML = '<div>server-second</div>'
      const app = createSSRApp(defineComponent({
        setup () {
          const activeKey = ref(firstKey)
          const { data } = useAsyncData(() => activeKey.value, promiseFn)
          activeKey.value = secondKey
          observedData = data.value
          return () => h('div', data.value)
        },
      }))

      nuxtApp.runWithContext(() => app.mount(container))
      onTestFinished(() => app.unmount())

      expect(observedData).toBe('server-second')
      expect(promiseFn).not.toHaveBeenCalled()
    })

    it('should preserve an SSR error during delayed component hydration without refetching', async () => {
      const nuxtApp = useNuxtApp()
      nuxtApp.isHydrating = false
      nuxtApp.payload._errors[uniqueKey] = createError({ status: 503, message: 'server failure' })
      const promiseFn = vi.fn(() => Promise.resolve('client'))

      const container = document.createElement('div')
      container.innerHTML = '<div>server failure</div>'
      let result!: ReturnType<typeof useAsyncData>
      const app = createSSRApp(defineComponent({
        setup () {
          result = useAsyncData(uniqueKey, promiseFn)
          return () => h('div', result.error.value?.message ?? result.data.value)
        },
      }))

      nuxtApp.runWithContext(() => app.mount(container))
      onTestFinished(() => app.unmount())
      await flushPromises()

      expect(result.status.value).toBe('error')
      expect(result.error.value).toMatchObject({ status: 503, message: 'server failure' })
      expect(result.data.value).toBeUndefined()
      expect(promiseFn).not.toHaveBeenCalled()
    })

    it('should consult custom `getCachedData` for a late-hydrating subscriber on a settled shared key', async () => {
      const logs = captureConsole()
      onTestFinished(logs.restore)
      const nuxtApp = useNuxtApp()
      nuxtApp.isHydrating = false
      nuxtApp.payload.data[uniqueKey] = 'server'
      let count = 0
      const promiseFn = vi.fn(() => Promise.resolve(`client-${++count}`))
      const getCachedData = vi.fn(() => undefined)

      const firstContainer = document.createElement('div')
      firstContainer.innerHTML = '<div>server</div>'
      const firstApp = createSSRApp(defineComponent({
        setup () {
          const { data } = useAsyncData(uniqueKey, promiseFn, { getCachedData })
          return () => h('div', data.value)
        },
      }))
      nuxtApp.runWithContext(() => firstApp.mount(firstContainer))
      onTestFinished(() => firstApp.unmount())
      await flushPromises()
      expect(promiseFn).toHaveBeenCalledTimes(1)
      const callsAfterFirst = getCachedData.mock.calls.length

      const secondContainer = document.createElement('div')
      secondContainer.innerHTML = '<div>server</div>'
      const secondApp = createSSRApp(defineComponent({
        setup () {
          const { data } = useAsyncData(uniqueKey, promiseFn, { getCachedData })
          return () => h('div', data.value)
        },
      }))
      nuxtApp.runWithContext(() => secondApp.mount(secondContainer))
      onTestFinished(() => secondApp.unmount())
      await flushPromises()

      expect(getCachedData.mock.calls.length).toBeGreaterThan(callsAfterFirst)
      expect(promiseFn).toHaveBeenCalledTimes(2)
      expect(useNuxtData(uniqueKey).data.value).toBe('client-2')
      logs.expectOnly([/^(?:\[Vue warn\]: Hydration|Hydration completed but contains mismatches\.)/])
    })

    it('should not overwrite pending status of an active shared request when a subscriber hydrates late', async () => {
      const nuxtApp = useNuxtApp()
      nuxtApp.isHydrating = false
      nuxtApp.payload.data[uniqueKey] = 'server'
      let resolveRefresh!: (value: string) => void
      const promiseFn = vi.fn(() => new Promise<string>((resolve) => { resolveRefresh = resolve }))

      let first!: ReturnType<typeof useAsyncData<string | undefined>>
      const firstContainer = document.createElement('div')
      firstContainer.innerHTML = '<div>server</div>'
      const firstApp = createSSRApp(defineComponent({
        setup () {
          first = useAsyncData(uniqueKey, promiseFn)
          return () => h('div', first.data.value)
        },
      }))
      nuxtApp.runWithContext(() => firstApp.mount(firstContainer))
      onTestFinished(() => firstApp.unmount())

      const refreshPromise = first.refresh()
      expect(first.status.value).toBe('pending')
      expect(first.pending.value).toBe(true)

      const secondContainer = document.createElement('div')
      secondContainer.innerHTML = '<div>server</div>'
      const secondApp = createSSRApp(defineComponent({
        setup () {
          const { data } = useAsyncData(uniqueKey, promiseFn)
          return () => h('div', data.value)
        },
      }))
      nuxtApp.runWithContext(() => secondApp.mount(secondContainer))
      onTestFinished(() => secondApp.unmount())

      expect(first.status.value).toBe('pending')
      expect(first.pending.value).toBe(true)
      expect(promiseFn).toHaveBeenCalledTimes(1)

      resolveRefresh('refreshed')
      await refreshPromise
      expect(first.status.value).toBe('success')
      expect(first.pending.value).toBe(false)
      expect(first.data.value).toBe('refreshed')
    })

    it('should expose `nuxtApp.isHydrating` to custom `getCachedData` for a late-hydrating subscriber on a settled shared key', async () => {
      const nuxtApp = useNuxtApp()
      nuxtApp.isHydrating = false
      const promiseFn = vi.fn(() => Promise.resolve('client'))
      const seenHydrating: Array<boolean | undefined> = []
      const getCachedData = vi.fn((key: string, app: NuxtApp) => {
        seenHydrating.push(app.isHydrating)
        return app.isHydrating ? app.payload.data[key] : undefined
      })

      const clientSubscriber = await mountSuspended(defineComponent({
        setup () {
          useAsyncData(uniqueKey, promiseFn, { getCachedData })
          return () => h('div')
        },
      }))
      await flushPromises()
      expect(promiseFn).toHaveBeenCalledTimes(1)
      expect(seenHydrating).toEqual([false])

      const container = document.createElement('div')
      container.innerHTML = '<div>client</div>'
      const hydratingApp = createSSRApp(defineComponent({
        setup () {
          const { data } = useAsyncData(uniqueKey, promiseFn, { getCachedData })
          return () => h('div', data.value)
        },
      }))
      nuxtApp.runWithContext(() => hydratingApp.mount(container))
      onTestFinished(() => {
        hydratingApp.unmount()
        clientSubscriber.unmount()
      })
      await flushPromises()

      expect(seenHydrating).toEqual([false, true])
      expect(nuxtApp.isHydrating).toBe(false)
      expect(promiseFn).toHaveBeenCalledTimes(1)
      expect(useNuxtData(uniqueKey).data.value).toBe('client')
    })
  })

  it('should retain the old data when a computed key changes', async () => {
    vi.useFakeTimers()
    const page = ref('index')
    const promiseFn = vi.fn(() => new Promise(resolve => setTimeout(() => resolve(page.value), 100)))
    const { data, status } = useAsyncData(() => page.value, promiseFn)

    vi.advanceTimersToNextTimer()
    await flushPromises()
    expect(data.value).toBe('index')
    expect(promiseFn).toHaveBeenCalledTimes(1)

    page.value = 'about'
    await nextTick()
    await flushPromises()
    expect(promiseFn).toHaveBeenCalledTimes(2)
    expect(data.value).toBe('index')
    expect(status.value).toBe('pending')

    vi.advanceTimersToNextTimer()
    await flushPromises()
    await nextTick()
    expect(data.value).toBe('about')
    expect(promiseFn).toHaveBeenCalledTimes(2)
    vi.useRealTimers()
  })

  // https://github.com/nuxt/nuxt/issues/33274
  it('should not execute handler multiple times when external watch is defined before useAsyncData with computed key', async () => {
    const q = ref('')
    const promiseFn = vi.fn((query: string) => Promise.resolve(`result for: ${query}`))

    // watch must be defined before useAsyncData to reproduce the bug
    watch(q, () => {})

    const { data, error } = await useAsyncData(
      () => `query-${q.value}`,
      () => promiseFn(q.value),
      {
        watch: [q],
        immediate: true,
      },
    )

    // Initial execute
    expect(data.value).toBe('result for: ')
    expect(promiseFn).toHaveBeenCalledTimes(1)
    expect(promiseFn).toHaveBeenNthCalledWith(1, '')

    // First key change
    q.value = 's'
    await nextTick()
    await flushPromises()

    expect(promiseFn).toHaveBeenCalledTimes(2)
    expect(promiseFn).toHaveBeenNthCalledWith(2, 's')
    expect(error.value).toBe(undefined)
    expect(data.value).toBe('result for: s')

    // Second key change
    q.value = 'se'
    await nextTick()
    await flushPromises()

    expect(promiseFn).toHaveBeenCalledTimes(3)
    expect(promiseFn).toHaveBeenNthCalledWith(3, 'se')
    expect(error.value).toBe(undefined)
    expect(data.value).toBe('result for: se')
  })

  it('should automatically re-execute when watched dependency changes', async () => {
    const q = ref('')
    const promiseFn = vi.fn((query: string) => Promise.resolve(`result for: ${query}`))

    const externalWatchSpy = vi.fn()
    watch(q, externalWatchSpy)

    const { data, error } = await useAsyncData(
      () => `auto-query-${q.value}`,
      () => promiseFn(q.value),
      {
        watch: [q],
        immediate: true,
      },
    )

    expect(data.value).toBe('result for: ')
    expect(promiseFn).toHaveBeenCalledWith('')

    // First change triggers automatic request
    q.value = 's'
    await nextTick()
    await flushPromises()

    expect(error.value).toBe(undefined)
    expect(data.value).toBe('result for: s')
    expect(promiseFn).toHaveBeenCalledWith('s')

    // Second change
    q.value = 'se'
    await nextTick()
    await flushPromises()

    expect(error.value).toBe(undefined)
    expect(data.value).toBe('result for: se')
    expect(promiseFn).toHaveBeenCalledWith('se')

    expect(externalWatchSpy).toHaveBeenCalledTimes(2)
    expect(promiseFn).toHaveBeenCalledTimes(3) // initial + 2 changes
  })

  // https://github.com/nuxt/nuxt/issues/33777
  it('should continue watching params after reactive key changes', async () => {
    vi.useFakeTimers()
    try {
      const id = ref('1')
      const page = ref(0)
      const promiseFn = vi.fn((id: string, page: number) => Promise.resolve(`id: ${id}, page: ${page}`))

      const params = computed(() => ({ id: id.value, page: page.value }))

      const { data, error } = await useAsyncData(
        () => `data-${id.value}`,
        () => promiseFn(params.value.id, params.value.page),
        {
          watch: [params],
          immediate: true,
        },
      )

      // Initial call
      expect(data.value).toBe('id: 1, page: 0')
      expect(promiseFn).toHaveBeenCalledTimes(1)
      expect(promiseFn).toHaveBeenLastCalledWith('1', 0)

      // Change key: id changes from '1' to '2'
      id.value = '2'
      await nextTick()
      await flushPromises()
      await vi.advanceTimersByTimeAsync(5)

      expect(promiseFn).toHaveBeenCalledTimes(2)
      expect(promiseFn).toHaveBeenLastCalledWith('2', 0)
      expect(error.value).toBe(undefined)
      expect(data.value).toBe('id: 2, page: 0')

      // Verify params watcher continues to work after key change (issue #33777)
      page.value = 1
      await nextTick()
      await flushPromises()
      await vi.advanceTimersByTimeAsync(5)

      expect(promiseFn).toHaveBeenCalledTimes(3)
      expect(promiseFn).toHaveBeenLastCalledWith('2', 1)
      expect(error.value).toBe(undefined)
      expect(data.value).toBe('id: 2, page: 1')

      // Another params change to be thorough
      page.value = 2
      await nextTick()
      await flushPromises()
      await vi.advanceTimersByTimeAsync(5)

      expect(promiseFn).toHaveBeenCalledTimes(4)
      expect(promiseFn).toHaveBeenLastCalledWith('2', 2)
      expect(error.value).toBe(undefined)
      expect(data.value).toBe('id: 2, page: 2')
    } finally {
      vi.useRealTimers()
    }
  })

  it('should trigger AbortController on clear', () => {
    let aborted = false

    class Mock {
      signal = { aborted: false }
      abort = () => {
        this.signal.aborted = true
        aborted = true
      }
    }
    vi.stubGlobal('AbortController',
      Mock,
    )
    // Manual implementation of Promise.withResolvers for compatibility
    let resolve: (value: boolean) => void
    const promise = new Promise<boolean>((res) => { resolve = res })
    const { clear } = useAsyncData('clear', () => promise)
    expect(aborted).toBe(false)
    clear()
    resolve!(true)
    expect(aborted).toBe(true)
  })

  it('should be externally cancellable when executing', async () => {
    vi.useFakeTimers()
    const controller = new AbortController()
    const promiseFn = vi.fn(() => new Promise(resolve => setTimeout(() => resolve('index'), 1000)))
    const { execute, status } = useAsyncData(() => 'index', promiseFn)
    vi.advanceTimersToNextTimer()
    await flushPromises()
    expect(status.value).toBe('success')
    execute({ signal: controller.signal })
    vi.advanceTimersByTime(100)
    expect(status.value).toBe('pending')
    controller.abort('test abort')
    await flushPromises()
    expect(status.value).toBe('idle')
    vi.useRealTimers()
  })

  it('should settle execute() when the request is aborted by an external signal', async () => {
    const controller = new AbortController()
    const { execute, status } = useAsyncData(uniqueKey, () => new Promise(resolve => setTimeout(() => resolve('value'), 1000)), { immediate: false })

    const promise = execute({ signal: controller.signal })
    controller.abort(new DOMException('Aborted', 'AbortError'))

    await Promise.race([
      promise,
      new Promise((_, reject) => setTimeout(() => reject(new Error('execute() never settled')), 500)),
    ])
    expect(status.value).toBe('idle')
  })

  it('should be cancellable via abort', async () => {
    vi.useFakeTimers()
    let count = 0
    const promiseFn = vi.fn(() => new Promise(resolve => setTimeout(() => resolve(count++), 1000)))
    const { clear, status } = useAsyncData(promiseFn)
    expect(status.value).toBe('pending')
    clear()
    await nextTick()
    await flushPromises()
    expect(status.value).toBe('idle')
    expect(count).toBe(0)
    vi.useRealTimers()
  })

  it('should abort handler signal', async () => {
    vi.useFakeTimers()
    let _signal: AbortController['signal']
    const promiseFn = vi.fn((_, { signal }) => {
      _signal = signal
      return new Promise(resolve => setTimeout(() => resolve('index'), 1000))
    })
    const { clear, status } = useAsyncData(promiseFn)
    expect(status.value).toBe('pending')
    clear()
    await nextTick()
    await flushPromises()
    expect(_signal!.aborted).toBe(true)
    vi.useRealTimers()
  })

  it('should not keep a settled call reachable from its handler signal', async () => {
    // A fetch can hold the signal it was given after the call settles (undici's `Request` does).
    // That signal must not keep the call's scope alive.
    setFlagsFromString('--expose-gc')
    const gc = runInNewContext('gc') as () => void
    let signal: AbortSignal | undefined
    const { execute } = useAsyncData(uniqueKey, (_, ctx) => {
      signal = ctx.signal
      return Promise.resolve('done')
    }, { immediate: false })
    // the options object only lives in the call's scope, so it tracks whether that scope is collected
    const run = async () => {
      const opts = { dedupe: 'cancel' as const }
      await execute(opts)
      return new WeakRef(opts)
    }
    const optsRef = await run()
    await new Promise(resolve => setTimeout(resolve, 0))
    gc()
    expect(signal!.aborted).toBe(false)
    expect(optsRef.deref()).toBeUndefined()
  })

  it('should not keep a settled call reachable from an external signal when AbortSignal.any is unavailable', async () => {
    const originalAbortSignalAny = AbortSignal.any
    onTestFinished(() => {
      AbortSignal.any = originalAbortSignalAny
    })
    // @ts-expect-error - testing polyfill path
    AbortSignal.any = undefined

    setFlagsFromString('--expose-gc')
    const gc = runInNewContext('gc') as () => void
    const externalController = new AbortController()
    let handlerSignalRef: WeakRef<AbortSignal> | undefined
    const { execute } = useAsyncData(uniqueKey, (_, ctx) => {
      handlerSignalRef = new WeakRef(ctx.signal)
      return Promise.resolve('done')
    }, { immediate: false })

    await execute({ signal: externalController.signal })
    await new Promise(resolve => setTimeout(resolve, 0))
    gc()

    expect(externalController.signal.aborted).toBe(false)
    expect(handlerSignalRef?.deref()).toBeUndefined()
  })

  it('should not abort a completed handler signal on subsequent refresh', async () => {
    const signals: AbortSignal[] = []
    const { execute } = useAsyncData(uniqueKey, (_, ctx) => {
      signals.push(ctx.signal)
      return Promise.resolve(signals.length)
    }, { immediate: false })

    await execute()
    await execute()

    expect(signals).toHaveLength(2)
    expect(signals[0]!.aborted).toBe(false)
    expect(signals[1]!.aborted).toBe(false)
  })

  it('should not abort a completed handler signal on subsequent refresh when AbortSignal.any is unavailable', async () => {
    const originalAbortSignalAny = AbortSignal.any
    onTestFinished(() => {
      AbortSignal.any = originalAbortSignalAny
    })
    // @ts-expect-error - testing polyfill path
    AbortSignal.any = undefined

    const externalController = new AbortController()
    const signals: AbortSignal[] = []
    const { execute } = useAsyncData(uniqueKey, (_, ctx) => {
      signals.push(ctx.signal)
      return Promise.resolve(signals.length)
    }, { immediate: false })

    await execute({ signal: externalController.signal })
    await execute()
    externalController.abort()

    expect(signals).toHaveLength(2)
    expect(signals[0]!.aborted).toBe(false)
    expect(signals[1]!.aborted).toBe(false)
  })

  it('should not reject a settled execute() when signal cleanup throws', async () => {
    const originalAbortSignalAny = AbortSignal.any
    onTestFinished(() => {
      AbortSignal.any = originalAbortSignalAny
    })
    // @ts-expect-error - testing polyfill path
    AbortSignal.any = undefined

    const signal = {
      aborted: false,
      addEventListener: vi.fn(),
      removeEventListener: vi.fn(() => {
        throw new Error('remove failed')
      }),
    } as unknown as AbortSignal

    const { data, pending, status, execute } = useAsyncData(uniqueKey, (_, ctx) => {
      vi.spyOn(ctx.signal, 'removeEventListener').mockImplementation(() => {
        throw new Error('handler signal remove failed')
      })
      return Promise.resolve('ok')
    }, { immediate: false })

    await expect(execute({ signal })).resolves.toBeUndefined()
    expect(data.value).toBe('ok')
    expect(status.value).toBe('success')
    expect(pending.value).toBe(false)
    expect(signal.removeEventListener).toHaveBeenCalledTimes(1)
  })

  it('should preserve the original error when signal addEventListener throws in polyfill', async () => {
    const originalAbortSignalAny = AbortSignal.any
    onTestFinished(() => {
      AbortSignal.any = originalAbortSignalAny
    })
    // @ts-expect-error - testing polyfill path
    AbortSignal.any = undefined

    const signal = {
      aborted: false,
      addEventListener: vi.fn(() => {
        throw new Error('add failed')
      }),
      removeEventListener: vi.fn(() => {
        throw new Error('remove failed')
      }),
    } as unknown as AbortSignal

    const { error, status, execute } = useAsyncData(uniqueKey, () => Promise.resolve('ok'), { immediate: false })

    await execute({ signal })
    expect(status.value).toBe('error')
    expect(error.value?.message).toBe('add failed')
    expect(signal.removeEventListener).not.toHaveBeenCalled()
  })

  it('should accept timeout', async () => {
    vi.useFakeTimers()
    const promiseFn = vi.fn(() => new Promise(resolve => setTimeout(() => resolve('index'), 1000)))
    const { status } = useAsyncData(promiseFn, { timeout: 1 })
    expect(status.value).toBe('pending')
    await vi.waitFor(() => { // todo: advanceTimersToNextTimer is not working here (?)
      expect(status.value).toBe('error')
    })
    vi.useRealTimers()
  })

  it('should handle already-aborted signal', async () => {
    const controller = new AbortController()
    controller.abort(new DOMException('Already aborted', 'AbortError'))

    const promiseFn = vi.fn(() => {
      return new Promise(resolve => setTimeout(() => resolve('test'), 100))
    })

    const { execute, status } = useAsyncData('already-aborted-test', promiseFn, {
      immediate: false,
    })

    execute({ signal: controller.signal })
    await flushPromises()

    // When signal is already aborted, the handler execution is aborted
    // so handler might not be called, and status is immediately set to idle
    expect(status.value).toBe('idle')
  })

  it('should merge multiple abort signals', async () => {
    vi.useFakeTimers()
    const controller1 = new AbortController()

    let receivedSignal: AbortSignal | undefined
    const promiseFn = vi.fn((_, { signal }) => {
      receivedSignal = signal
      return new Promise(resolve => setTimeout(() => resolve('test'), 1000))
    })

    const { execute, status, error } = useAsyncData('test-merge', promiseFn, { immediate: false })

    execute({ signal: controller1.signal })
    expect(status.value).toBe('pending')

    // Abort via first controller
    controller1.abort(new Error('Aborted by controller1'))
    await flushPromises()

    // External abort results in error state (not idle), with AbortError
    expect(status.value).toBe('error')
    expect(error.value).toBeTruthy()
    expect(receivedSignal?.aborted).toBe(true)

    vi.useRealTimers()
  })

  it('should work when AbortSignal.reason is unavailable (older browsers)', async () => {
    vi.useFakeTimers()

    const originalAbortSignalAny = AbortSignal.any

    // Mock older AbortController without .reason property
    class OldAbortSignal {
      aborted = false
      private listeners: Array<{ event: string, callback: () => void }> = []

      addEventListener (event: string, callback: () => void, _options?: { once?: boolean, signal?: AbortSignal }) {
        this.listeners.push({ event, callback })
      }

      removeEventListener (event: string, callback: () => void) {
        this.listeners = this.listeners.filter(l => !(l.event === event && l.callback === callback))
      }

      dispatchAbort () {
        this.aborted = true
        // No reason property in old browsers
        for (const listener of this.listeners.filter(l => l.event === 'abort')) {
          listener.callback()
        }
      }
    }

    class OldAbortController {
      signal = new OldAbortSignal()

      abort () {
        this.signal.dispatchAbort()
      }
    }

    vi.stubGlobal('AbortController', OldAbortController)
    // Also remove AbortSignal.any to force polyfill usage
    // @ts-expect-error - deliberately removing method
    AbortSignal.any = undefined

    const promiseFn = vi.fn(() => new Promise(resolve => setTimeout(() => resolve('test'), 1000)))

    const { clear, status } = useAsyncData(promiseFn)
    expect(status.value).toBe('pending')

    clear()
    await flushPromises()

    expect(status.value).toBe('idle')

    AbortSignal.any = originalAbortSignalAny
    vi.unstubAllGlobals()
    vi.useRealTimers()
  })

  it('should handle abort during dedupe:defer', async () => {
    vi.useFakeTimers()
    let callCount = 0
    const promiseFn = vi.fn(() => new Promise(resolve => setTimeout(() => resolve(++callCount), 1000)))

    const { execute, clear, status } = useAsyncData(promiseFn, { dedupe: 'defer', immediate: false })

    execute()
    expect(status.value).toBe('pending')

    execute() // Should defer to existing request
    expect(promiseFn).toHaveBeenCalledTimes(1)

    clear() // Abort both
    await flushPromises()

    expect(status.value).toBe('idle')
    expect(callCount).toBe(0)

    vi.useRealTimers()
  })

  it('should handle abort during dedupe:cancel', async () => {
    vi.useFakeTimers()
    let abortedCount = 0
    const promiseFn = vi.fn((_, { signal }) => {
      signal.addEventListener('abort', () => abortedCount++)
      return new Promise(resolve => setTimeout(() => resolve('test'), 1000))
    })

    const { execute, status } = useAsyncData(promiseFn, { dedupe: 'cancel', immediate: false })

    execute()
    expect(status.value).toBe('pending')

    execute() // Should cancel previous and start new
    await flushPromises()

    expect(abortedCount).toBe(1) // First request was aborted
    expect(promiseFn).toHaveBeenCalledTimes(2)

    vi.useRealTimers()
  })

  it('should accept signal in refresh()', async () => {
    const controller = new AbortController()

    const promiseFn = vi.fn(() => Promise.resolve('test'))

    const { refresh, status } = await useAsyncData('refresh-signal-test', promiseFn)
    expect(status.value).toBe('success')

    refresh({ signal: controller.signal })
    // Abort with DOMException to get idle state
    controller.abort(new DOMException('Aborted', 'AbortError'))
    await flushPromises()

    // AbortError causes idle state (not error)
    expect(status.value).toBe('idle')
  })

  it('should clear error when clearing after error', async () => {
    const { data, error, status, clear } = await useAsyncData(() => Promise.reject(new Error('test error')))

    expect(status.value).toBe('error')
    expect(error.value).toBeTruthy()

    clear()

    expect(data.value).toBeUndefined()
    expect(error.value).toBe(undefined)
    expect(status.value).toBe('idle')
  })

  it('should abort ongoing request when clearing', async () => {
    vi.useFakeTimers()
    let aborted = false

    const promiseFn = vi.fn((_, { signal }) => {
      signal.addEventListener('abort', () => { aborted = true })
      return new Promise(resolve => setTimeout(() => resolve('test'), 1000))
    })

    const { clear, status } = useAsyncData(promiseFn)
    expect(status.value).toBe('pending')

    clear()
    await flushPromises()

    expect(aborted).toBe(true)
    expect(status.value).toBe('idle')

    vi.useRealTimers()
  })

  it('should resolve deduped promises at the same time', async () => {
    vi.useFakeTimers()
    let count = 0
    const promiseFn = vi.fn(() => new Promise(resolve => setTimeout(() => resolve(++count), 100)))

    const resolved = {
      p1: false,
      p2: false,
      p3: false,
      p4: false,
    }

    const p1 = useAsyncData('sameKey', promiseFn, { dedupe: 'cancel' })
    p1.then(() => { resolved.p1 = true })
    vi.advanceTimersByTime(90)

    const p2 = useAsyncData('sameKey', promiseFn, { dedupe: 'cancel' })
    const p3 = useAsyncData('sameKey', promiseFn, { dedupe: 'cancel' })
    const p4 = useAsyncData('sameKey', promiseFn, { dedupe: 'cancel' })
    p2.then(() => { resolved.p2 = true })
    p3.then(() => { resolved.p3 = true })
    p4.then(() => { resolved.p4 = true })

    vi.advanceTimersByTime(60)
    await flushPromises()
    expect(resolved).toEqual({ p1: false, p2: false, p3: false, p4: false })

    vi.advanceTimersByTime(40)
    const res = await Promise.all([p1, p2, p3, p4])

    expect(resolved).toEqual({ p1: true, p2: true, p3: true, p4: true })
    expect(promiseFn).toHaveBeenCalledTimes(4)

    for (const r of res) {
      expect(r.data.value).toBe(4)
    }

    vi.useRealTimers()
  })

  // https://github.com/nuxt/nuxt/issues/32154
  it('should not cause error with v-once after navigation', async () => {
    const router = useRouter()

    const WrapperComponent = defineComponent({
      name: 'WrapperComponent',
      setup (_, { slots }) {
        return () => h('div', slots.default?.())
      },
    })

    const HomePage = defineComponent({
      name: 'HomePage',
      components: { WrapperComponent },
      async setup () {
        const { data } = await useAsyncData('v-once-home-page', () => Promise.resolve({ foo: 'bar' }))
        const foo = computed(() => data.value!.foo)
        return { foo }
      },
      template: `<div><WrapperComponent v-once>{{ foo }}</WrapperComponent></div>`,
    })

    const OtherPage = defineComponent({
      name: 'OtherPage',
      setup () {
        return () => h('div', 'Other Page')
      },
    })

    router.addRoute({ name: 'v-once-home', path: '/v-once-home', component: HomePage })
    router.addRoute({ name: 'v-once-other', path: '/v-once-other', component: OtherPage })

    const errors: Error[] = []
    const errorHandler = (err: unknown) => {
      errors.push(err as Error)
    }

    try {
      const el = await mountSuspended({ render: () => h(NuxtPage) }, {
        global: {
          config: {
            errorHandler,
          },
        },
      })

      await navigateTo('/v-once-home')
      await flushPromises()
      expect(el.html()).toContain('bar')

      await navigateTo('/v-once-other')
      await flushPromises()
      expect(el.html()).toContain('Other Page')

      await navigateTo('/v-once-home')
      await flushPromises()

      // we should not get 'TypeError: Cannot read properties of undefined (reading 'foo')'
      expect(errors[0]).toBeUndefined()
      expect(el.html()).toContain('bar')

      el.unmount()
    } finally {
      // Clean up routes
      router.removeRoute('v-once-home')
      router.removeRoute('v-once-other')
    }
  })

  // https://github.com/nuxt/nuxt/issues/31576
  it('should call getCachedData only once when concurrent useAsyncData calls share a key', async () => {
    const key = `dedupe-getCachedData-${++counter}`
    const getCachedData = vi.fn((_key: string, nuxtApp: NuxtApp) => nuxtApp.payload.data[_key])
    const promiseFn = vi.fn(() => Promise.resolve('value'))

    const promises = Array.from({ length: 10 }, () =>
      useAsyncData(key, promiseFn, { getCachedData, dedupe: 'defer' }),
    )
    await Promise.all(promises)

    expect(getCachedData).toHaveBeenCalledTimes(1)
    expect(promiseFn).toHaveBeenCalledTimes(1)
    for (const p of promises) {
      expect((await p).data.value).toBe('value')
    }
  })

  it('should re-fetch after clearNuxtData rather than serving the cached lookup from a previous call', async () => {
    const key = `clear-getCachedData-${++counter}`
    const nuxtApp = useNuxtApp()
    nuxtApp.payload.data[key] = 'initial-payload'

    let fetchCount = 0
    const handler = () => {
      fetchCount++
      return Promise.resolve(`fresh-${fetchCount}`)
    }
    const getCachedData = (k: string, app: NuxtApp) => app.payload.data[k]

    const { data: first } = await useAsyncData(key, handler, { getCachedData })
    expect(first.value).toBe('initial-payload')
    expect(fetchCount).toBe(0)

    clearNuxtData(key)

    const { data: second } = await useAsyncData(key, handler, { getCachedData })
    expect(fetchCount).toBe(1)
    expect(second.value).toBe('fresh-1')
  })

  // https://github.com/nuxt/nuxt/issues/35116
  it('should call getCachedData for a useLazyAsyncData subscriber that mounts after the initial fetch settled', async () => {
    const key = `late-subscriber-getCachedData-lazy-${++counter}`
    const getCachedData = vi.fn((_key: string, nuxtApp: NuxtApp) => nuxtApp.payload.data[_key])
    const promiseFn = vi.fn(() => Promise.resolve('value'))

    const persistentComponent = defineComponent({
      setup () {
        useLazyAsyncData(key, promiseFn, { getCachedData })
        return () => h('div')
      },
    })
    const lateComponent = defineComponent({
      setup () {
        useLazyAsyncData(key, promiseFn, { getCachedData })
        return () => h('div')
      },
    })

    const persistent = await mountSuspended(persistentComponent)
    await flushPromises()
    expect(promiseFn).toHaveBeenCalledTimes(1)
    const callsAfterFirst = getCachedData.mock.calls.length

    const late = await mountSuspended(lateComponent)
    await flushPromises()

    // the late subscriber must consult getCachedData...
    expect(getCachedData.mock.calls.length).toBeGreaterThan(callsAfterFirst)
    // ...and must reuse the cached payload rather than re-running the handler
    expect(promiseFn).toHaveBeenCalledTimes(1)

    late.unmount()
    persistent.unmount()
  })

  it('should cancel an in-flight request when a cache hit supersedes it', async () => {
    let resolveHandler!: (value: string) => void
    let signal!: AbortSignal
    const handler = vi.fn((_nuxtApp: NuxtApp, ctx: { signal: AbortSignal }) => {
      signal = ctx.signal
      return new Promise<string>((resolve) => { resolveHandler = resolve })
    })
    let cached: string | undefined = undefined

    const { data, execute, status } = useAsyncData(uniqueKey, handler, {
      immediate: false,
      getCachedData: () => cached,
    })

    execute()
    await nextTick()
    expect(status.value).toBe('pending')

    cached = 'from-cache'
    await execute()
    expect(signal.aborted).toBe(true)
    expect(data.value).toBe('from-cache')
    expect(status.value).toBe('success')

    resolveHandler('from-network')
    await flushPromises()

    expect(data.value).toBe('from-cache')
    expect(status.value).toBe('success')

    clearNuxtData(uniqueKey)
  })

  it('should not let a request superseded by a cache hit during its transform overwrite the cached value', async () => {
    let resolveTransform!: (value: string) => void
    let cached: string | undefined = undefined

    const { data, execute, status } = useAsyncData(uniqueKey, () => Promise.resolve('from-network'), {
      immediate: false,
      getCachedData: () => cached,
      transform: () => new Promise<string>((resolve) => { resolveTransform = resolve }),
    })

    execute()
    await flushPromises()
    expect(resolveTransform).toBeDefined()

    cached = 'from-cache'
    await execute()
    expect(data.value).toBe('from-cache')

    resolveTransform('transformed')
    await flushPromises()

    expect(data.value).toBe('from-cache')
    expect(status.value).toBe('success')

    clearNuxtData(uniqueKey)
  })

  it('should not let a later subscriber cancel a refresh with the initial cache lookup', async () => {
    let resolveHandler!: (value: string) => void
    const handler = vi.fn(() => new Promise<string>((resolve) => { resolveHandler = resolve }))
    const getCachedData = (_key: string, _nuxtApp: NuxtApp, ctx: { cause: AsyncDataRefreshCause }) => ctx.cause === 'initial' ? 'from-cache' : undefined

    const scope = effectScope()
    const first = scope.run(() => useAsyncData(uniqueKey, handler, { getCachedData }))!
    expect(first.data.value).toBe('from-cache')

    const refreshed = first.refresh()
    expect(first.status.value).toBe('pending')

    const second = scope.run(() => useAsyncData(uniqueKey, handler, { getCachedData }))!
    resolveHandler('from-network')
    await refreshed
    await flushPromises()

    expect(first.data.value).toBe('from-network')
    expect(second.data.value).toBe('from-network')
    scope.stop()
    clearNuxtData(uniqueKey)
  })

  it('should not let a subscriber switching key cancel a refresh with its initial cache lookup', async () => {
    let resolveHandler!: (value: string) => void
    const handler = vi.fn(() => new Promise<string>((resolve) => { resolveHandler = resolve }))
    const getCachedData = (_key: string, _nuxtApp: NuxtApp, ctx: { cause: AsyncDataRefreshCause }) => ctx.cause === 'initial' ? 'from-cache' : undefined

    const scope = effectScope()
    const first = scope.run(() => useAsyncData(uniqueKey, handler, { getCachedData }))!
    const key = shallowRef(`${uniqueKey}-other`)
    const second = scope.run(() => useAsyncData(key, handler, { getCachedData }))!

    const refreshed = first.refresh()
    expect(first.status.value).toBe('pending')

    key.value = uniqueKey
    resolveHandler('from-network')
    await refreshed
    await flushPromises()

    expect(first.data.value).toBe('from-network')
    expect(second.data.value).toBe('from-network')
    scope.stop()
    clearNuxtData([uniqueKey, `${uniqueKey}-other`])
  })

  it('should not execute when enabled is false', async () => {
    const promiseFn = vi.fn(() => Promise.resolve('test'))
    const { data, pending, status } = await useAsyncData(uniqueKey, promiseFn, { enabled: false })

    expect(promiseFn).not.toHaveBeenCalled()
    expect(data.value).toBe(undefined)
    expect(pending.value).toBe(false)
    expect(status.value).toBe('idle')
  })

  it('should work with reactive `enabled`', async () => {
    const promiseFn = vi.fn(() => Promise.resolve('test'))
    const enabledRef = ref(false)
    const enabledComputed = computed(() => enabledRef.value)
    const enabledFn = () => enabledRef.value

    for (const enabled of [enabledRef, enabledComputed, enabledFn]) {
      promiseFn.mockClear()
      enabledRef.value = false

      const { data, pending, status, execute } = await useAsyncData(uniqueKey, promiseFn, { enabled, immediate: false })

      expect(promiseFn).not.toHaveBeenCalled()
      expect(data.value).toBe(undefined)
      expect(pending.value).toBe(false)
      expect(status.value).toBe('idle')

      // Try to execute when enabled is false - should be blocked
      await execute()
      expect(promiseFn).not.toHaveBeenCalled()
      expect(data.value).toBe(undefined)

      // Enable and execute - should work
      enabledRef.value = true
      await execute()

      expect(promiseFn).toHaveBeenCalledTimes(1)
      expect(data.value).toBe('test')
      expect(pending.value).toBe(false)
      expect(status.value).toBe('success')

      // Reset for next iteration
      clearNuxtData(uniqueKey)
    }
  })

  it('should use default value when enabled is false', async () => {
    const promiseFn = vi.fn(() => Promise.resolve('test'))
    const { data } = await useAsyncData(uniqueKey, promiseFn, {
      enabled: false,
      default: () => 'default',
    })

    expect(promiseFn).not.toHaveBeenCalled()
    expect(data.value).toBe('default')
  })

  it('should be blocked by enabled even on manual refresh', async () => {
    const promiseFn = vi.fn(() => Promise.resolve('test'))
    const enabled = ref(false)
    const { data, refresh } = await useAsyncData(uniqueKey, promiseFn, { enabled })

    expect(promiseFn).not.toHaveBeenCalled()
    expect(data.value).toBe(undefined)

    // Try to refresh when enabled is false - should be blocked
    await refresh({ cause: 'refresh:manual' })
    expect(promiseFn).not.toHaveBeenCalled()
    expect(data.value).toBe(undefined)

    // Enable and refresh - should work
    enabled.value = true
    await refresh({ cause: 'refresh:manual' })
    expect(promiseFn).toHaveBeenCalledTimes(1)
    expect(data.value).toBe('test')
  })

  it('should respect enabled barrier in watch triggers', async () => {
    const promiseFn = vi.fn(() => Promise.resolve('test'))
    const enabled = ref(true)
    const watchSource = ref(1)

    // First, test that watch works when enabled is true
    const { data } = await useAsyncData(uniqueKey, promiseFn, {
      enabled,
      watch: [watchSource],
    })

    // Initial execution should happen because immediate defaults to true
    expect(promiseFn).toHaveBeenCalledTimes(1)
    expect(data.value).toBe('test')

    // Now disable and change watch source - should be blocked
    enabled.value = false
    watchSource.value++
    await nextTick()
    await flushPromises()

    // Wait a bit more to ensure debounce settles
    await new Promise(resolve => setTimeout(resolve, 10))
    expect(promiseFn).toHaveBeenCalledTimes(1) // No additional calls

    // Enable again and change watch source - should trigger
    enabled.value = true
    watchSource.value++
    await nextTick()
    await flushPromises()

    // Wait for debounced execution
    await new Promise(resolve => setTimeout(resolve, 10))
    expect(promiseFn).toHaveBeenCalledTimes(2) // Should be called again
  })

  it('should work with enabled and lazy option together', async () => {
    const promiseFn = vi.fn(() => Promise.resolve('test'))
    const enabled = ref(false)

    let asyncDataRef: ReturnType<typeof useAsyncData>

    const component = defineComponent({
      setup () {
        asyncDataRef = useAsyncData(uniqueKey, promiseFn, { enabled, lazy: true })
        return () => h('div', asyncDataRef.data.value || 'loading')
      },
    })

    const wrapper = await mountSuspended(component)
    expect(promiseFn).not.toHaveBeenCalled()
    expect(wrapper.text()).toBe('loading')

    // Enable and manually execute - should work
    enabled.value = true
    await asyncDataRef!.execute()

    expect(promiseFn).toHaveBeenCalledTimes(1)
    expect(wrapper.text()).toBe('test')
  })

  it('should cancel the pending request when `enabled` changes from true to false', async () => {
    let resolve!: (value: string) => void
    const promiseFn = vi.fn(() => new Promise<string>((res) => { resolve = res }))
    const enabled = ref(true)

    const { data, status, execute } = await useAsyncData(uniqueKey, promiseFn, { enabled, immediate: false })

    const promise = execute()
    expect(status.value).toBe('pending')

    enabled.value = false
    await nextTick()

    // the late result must not be applied to a cancelled request
    resolve('late')
    await promise.catch(() => {})

    expect(status.value).toBe('idle')
    expect(data.value).toBeUndefined()
  })

  it('should still clear data when `clear()` is called while disabled', async () => {
    const promiseFn = vi.fn(() => Promise.resolve('test'))
    const enabled = ref(true)

    const { data, status, clear } = await useAsyncData(uniqueKey, promiseFn, { enabled })
    expect(data.value).toBe('test')

    enabled.value = false
    await nextTick()

    clear()
    expect(data.value).toBeUndefined()
    expect(status.value).toBe('idle')
  })

  it('should not treat inherited object properties as cached data', async () => {
    const handler = vi.fn(() => Promise.resolve('value'))
    const { data, error } = await useAsyncData('constructor', handler)

    expect(handler).toHaveBeenCalledTimes(1)
    expect(data.value).toBe('value')
    expect(error.value).toBeUndefined()
    clearNuxtData('constructor')
  })

  it('does not cross-pollute cache slots when the reactive key changes (#32836)', async () => {
    const keyA = `${uniqueKey}-a`
    const keyB = `${uniqueKey}-b`
    const handler = vi.fn((param: string) => Promise.resolve(`hello ${param}`))
    // caching strategy that always respects the per-key cache via `useNuxtData`
    const getCachedData = (key: string, nuxtApp: NuxtApp, ctx: { cause: AsyncDataRefreshCause }) => {
      if (nuxtApp.isHydrating) {
        return nuxtApp.payload.data[key]
      }
      const { data } = useNuxtData<string>(key)
      if (ctx.cause !== 'refresh:manual' && ctx.cause !== 'refresh:hook' && data.value) {
        return data.value
      }
    }

    const keyRef = ref(keyA)
    const { data } = await useAsyncData(keyRef, () => handler(keyRef.value), { getCachedData })
    expect(data.value).toBe(`hello ${keyA}`)
    expect(handler).toHaveBeenCalledTimes(1)

    keyRef.value = keyB
    await flushPromises()

    // the new key's slot must hold the new key's data, not the previous key's
    const { data: nuxtDataB } = useNuxtData(keyB)
    expect(nuxtDataB.value).toBe(`hello ${keyB}`)
    expect(data.value).toBe(`hello ${keyB}`)
    expect(handler).toHaveBeenCalledTimes(2)
  })

  describe('scope disposal during parent render', () => {
    it('should not cause recursive parent re-renders when a child with useAsyncData remounts', async () => {
      const key = `remount-child-async-${++counter}`
      const Child = defineComponent({
        setup () {
          useAsyncData(key, () => Promise.resolve('ok'))
          return () => h('p', 'child')
        },
      })

      let parentRenders = 0
      const count = ref(0)
      const Parent = defineComponent({
        setup () {
          return () => {
            parentRenders++
            return h('div', { 'data-count': count.value }, [
              h(() => h(Child)),
            ])
          }
        },
      })

      const wrapper = await mountSuspended(Parent)
      onTestFinished(() => wrapper.unmount())
      expect(parentRenders).toBe(1)

      count.value++
      await nextTick()
      await nextTick()

      expect(parentRenders).toBe(2)
    })

    it('should not cause recursive parent re-renders when a child with an in-flight useAsyncData remounts', async () => {
      const key = `remount-pending-async-${++counter}`
      const aborted = ref(0)
      const Child = defineComponent({
        setup () {
          useAsyncData(key, (_nuxtApp, { signal }) => new Promise<string>(() => {
            signal.addEventListener('abort', () => {
              aborted.value = aborted.value + 1
            })
          }))
          return () => h('p', 'child')
        },
      })

      let parentRenders = 0
      const count = ref(0)
      const Parent = defineComponent({
        setup () {
          return () => {
            parentRenders++
            return h('div', { 'data-count': count.value }, [
              h(() => h(Child)),
            ])
          }
        },
      })

      const wrapper = await mountSuspended(Parent)
      onTestFinished(() => wrapper.unmount())
      expect(parentRenders).toBe(1)

      count.value++
      await nextTick()
      await nextTick()

      expect(parentRenders).toBe(2)
      expect(aborted.value).toBe(1)
    })

    it('should not re-render parent after unmounting a child with useAsyncData', async () => {
      const key = `unmount-child-async-${++counter}`
      const Child = defineComponent({
        setup () {
          useAsyncData(key, () => Promise.resolve('ok'))
          return () => h('p', 'child')
        },
      })

      let parentRenders = 0
      const show = ref(true)
      const Parent = defineComponent({
        setup () {
          return () => {
            parentRenders++
            return h('div', show.value ? [h(Child)] : [])
          }
        },
      })

      const wrapper = await mountSuspended(Parent)
      onTestFinished(() => wrapper.unmount())
      expect(parentRenders).toBe(1)

      show.value = false
      await flushPromises()

      expect(parentRenders).toBe(2)
    })

    it('should not track reactive key or cause recursive parent re-renders when a child with reactive-key useAsyncData unmounts', async () => {
      const nuxtApp = useNuxtApp()
      const id = ref(1)
      const keyPrefix = `remount-reactive-async-${++counter}`
      const Child = defineComponent({
        setup () {
          useAsyncData(() => `${keyPrefix}-${id.value}`, () => Promise.resolve('ok'))
          return () => h('p', 'child')
        },
      })

      let parentRenders = 0
      const show = ref(true)
      const count = ref(0)
      const Parent = defineComponent({
        setup () {
          return () => {
            parentRenders++
            return h('div', { 'data-count': count.value }, show.value ? [h(() => h(Child))] : [])
          }
        },
      })

      const wrapper = await mountSuspended(Parent)
      onTestFinished(() => wrapper.unmount())
      expect(parentRenders).toBe(1)

      count.value++
      await flushPromises()
      expect(parentRenders).toBe(2)

      id.value = 2
      await flushPromises()
      expect(parentRenders).toBe(2)

      show.value = false
      await flushPromises()
      expect(parentRenders).toBe(3)
      expect(nuxtApp._asyncData[`${keyPrefix}-2`]).toBeUndefined()

      id.value = 3
      await flushPromises()
      expect(parentRenders).toBe(3)
    })

    it('should not re-render parent when a child with useNuxtData unmounts', async () => {
      const key = `dispose-nuxt-data-${++counter}`
      const seedScope = effectScope()
      seedScope.run(() => {
        useAsyncData(key, () => Promise.resolve('ok'))
      })
      await flushPromises()

      const Child = defineComponent({
        setup () {
          useNuxtData(key)
          return () => h('p', 'child')
        },
      })

      let parentRenders = 0
      const show = ref(true)
      const Parent = defineComponent({
        setup () {
          return () => {
            parentRenders++
            return h('div', show.value ? [h(Child)] : [])
          }
        },
      })

      const wrapper = await mountSuspended(Parent)
      onTestFinished(() => wrapper.unmount())
      expect(parentRenders).toBe(1)

      seedScope.stop()

      show.value = false
      await flushPromises()

      expect(parentRenders).toBe(2)
    })

    it('should not re-render parent when a child with useNuxtData disposes while request is in flight', async () => {
      const key = `dispose-pending-nuxt-data-${++counter}`
      const seedScope = effectScope()
      seedScope.run(() => {
        useAsyncData(key, () => new Promise<string>(() => {}))
      })

      const Child = defineComponent({
        setup () {
          useNuxtData(key)
          return () => h('p', 'child')
        },
      })

      let parentRenders = 0
      const count = ref(0)
      const Parent = defineComponent({
        setup () {
          return () => {
            parentRenders++
            return h('div', { 'data-count': count.value }, [
              h(() => h(Child)),
            ])
          }
        },
      })

      const wrapper = await mountSuspended(Parent)
      onTestFinished(() => wrapper.unmount())
      expect(parentRenders).toBe(1)

      seedScope.stop()

      count.value++
      await flushPromises()

      expect(parentRenders).toBe(2)
    })

    it('should not re-render parent when a child with useNuxtData is replaced by useAsyncData', async () => {
      const key = `replace-nuxt-data-with-async-${++counter}`
      const seedScope = effectScope()
      seedScope.run(() => {
        useAsyncData(key, () => Promise.resolve('ok'))
      })
      await flushPromises()

      const NuxtDataChild = defineComponent({
        setup () {
          useNuxtData(key)
          return () => h('p', 'nuxt-data')
        },
      })

      const AsyncDataChild = defineComponent({
        setup () {
          useAsyncData(key, () => Promise.resolve('ok'))
          return () => h('p', 'async-data')
        },
      })

      let parentRenders = 0
      const useAsync = ref(false)
      const Parent = defineComponent({
        setup () {
          return () => {
            parentRenders++
            return h('div', [
              useAsync.value ? h(AsyncDataChild) : h(NuxtDataChild),
            ])
          }
        },
      })

      const wrapper = await mountSuspended(Parent)
      onTestFinished(() => wrapper.unmount())
      expect(parentRenders).toBe(1)

      seedScope.stop()

      useAsync.value = true
      await flushPromises()

      expect(parentRenders).toBe(2)
    })
  })

  it('should preserve the active registration when getCachedData changes a reactive key', async () => {
    const nuxtApp = useNuxtApp()
    const prefix = `nested-key-change-${++counter}`
    const keyRef = ref(`${prefix}-a`)
    let resolveC!: (value: string) => void
    const handler = vi.fn(() => {
      if (keyRef.value === `${prefix}-c`) {
        return new Promise<string>((resolve) => { resolveC = resolve })
      }
      return Promise.resolve(keyRef.value)
    })

    const scope = effectScope()
    let res!: ReturnType<typeof useAsyncData>
    scope.run(() => {
      res = useAsyncData(keyRef, handler, {
        getCachedData (key) {
          if (key === `${prefix}-b`) {
            keyRef.value = `${prefix}-c`
          }
          return undefined
        },
      })
    })
    await flushPromises()
    expect(res.data.value).toBe(`${prefix}-a`)

    keyRef.value = `${prefix}-b`
    expect(keyRef.value).toBe(`${prefix}-c`)
    expect(res.status.value).toBe('pending')
    expect(nuxtApp._asyncData[`${prefix}-c`]?._deps).toBe(1)

    resolveC('from-c')
    await flushPromises()
    expect(res.status.value).toBe('success')
    expect(res.data.value).toBe('from-c')

    scope.stop()
    await flushPromises()
    expect(nuxtApp._asyncData[`${prefix}-c`]?._deps).toBe(0)
  })
})
