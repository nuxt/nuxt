/// <reference path="../fixtures/basic/.nuxt/nuxt.d.ts" />

import { afterEach, beforeEach, describe, expect, it, onTestFinished, vi } from 'vitest'
import { defineEventHandler } from 'h3'
import { mountSuspended, registerEndpoint } from '@nuxt/test-utils/runtime'
import { hasProtocol } from 'ufo'
import { flushPromises } from '@vue/test-utils'
import { NavigationFailureType, isNavigationFailure } from 'vue-router'
import { createApp, effectScope, inject } from 'vue'
import { headSymbol } from '@unhead/vue'

import * as composables from '#app/composables'
import { _showErrorUnlessCrawler, clearError, showError, useError } from '#app/composables/error'
import { useNuxtApp } from '#app/nuxt'
import type { NuxtApp } from '#app/nuxt'
import { injectHead } from '#app/composables/head'
import * as idleCallback from '#app/compat/idle-callback'
import { onNuxtReady } from '#app/composables/ready'
import { setResponseStatus, useRequestEvent, useRequestFetch, useRequestHeaders, useResponseHeader } from '#app/composables/ssr'
import { clearNuxtState, useState } from '#app/composables/state'
import { useRequestURL } from '#app/composables/url'
import { getAppManifest, getRouteRules } from '#app/composables/manifest'
import { callOnce } from '#app/composables/once'
import { useLoadingIndicator } from '#app/composables/loading-indicator'
import { useRouteAnnouncer } from '#app/composables/route-announcer'
import { useAnnouncer } from '#app/composables/announcer'
import { addRouteMiddleware, encodeRoutePath, encodeURL, onBeforeRouteLeave, onBeforeRouteUpdate, resolveRouteObject, useRouter } from '#app/composables/router'
import { useRuntimeHook } from '#app/composables/runtime-hook'
import { loadPayload, preloadPayload, shouldLoadPayload } from '#app/composables/payload'
import { NuxtPage } from '#components'
import routerOptions from '#build/router.options.mjs'
import { navigateToDefaults } from '#build/nuxt.config.mjs'
import { captureConsole, withAllowedLogs, withDiagnostics } from '../capture-console.ts'
import type { ConsoleCapture } from '../capture-console.ts'

import { isTestingAppManifest } from '../matrix'

registerEndpoint('/api/test', defineEventHandler(event => ({
  method: event.req.method,
  headers: Object.fromEntries(event.req.headers.entries()),
})))

// the test environment builds with `ssr: false`, which disables payload extraction
vi.mock('#build/nuxt.config.mjs', async importOriginal => ({
  ...await importOriginal<Record<string, unknown>>(),
  payloadExtraction: true,
}))

const routeRulesMatcher = vi.hoisted(() => ({ calls: 0 }))
vi.mock('#build/route-rules.mjs', async (importOriginal) => {
  const original = await importOriginal<{ default: (path: string) => Record<string, any> }>()
  return {
    ...original,
    default: (path: string) => {
      routeRulesMatcher.calls++
      return original.default(path)
    },
  }
})

const appBaseURL = vi.hoisted(() => ({ value: undefined as string | undefined }))
vi.mock('#internal/nuxt/paths', async (importOriginal) => {
  const original = await importOriginal<{ baseURL: () => string }>()
  return {
    ...original,
    baseURL: () => appBaseURL.value ?? original.baseURL(),
  }
})

describe('app config', () => {
  it('can be updated', () => {
    const appConfig = useAppConfig()
    expect(appConfig).toStrictEqual({ nuxt: {} })

    type UpdateAppConfig = Parameters<typeof updateAppConfig>[0]

    const initConfig: UpdateAppConfig = {
      new: 'value',
      nuxt: { nested: 42 },
      regExp: /foo/g,
      date: new Date(1111, 11, 11),
      arr: [1, 2, 3],
    }
    updateAppConfig(initConfig)
    expect(appConfig).toStrictEqual(initConfig)

    const newConfig: UpdateAppConfig = {
      nuxt: { anotherNested: 24 },
      regExp: /bar/g,
      date: new Date(2222, 12, 12),
      arr: [4, 5],
    }
    updateAppConfig(newConfig)
    expect(appConfig).toStrictEqual({
      ...initConfig,
      ...newConfig,
      nuxt: { ...initConfig.nuxt, ...newConfig.nuxt },
      arr: [4, 5, 3],
    })
  })
})

describe('composables', () => {
  it('are all tested', () => {
    const testedComposables: string[] = [
      'useRouteAnnouncer',
      'useAnnouncer',
      'clearNuxtData',
      'refreshNuxtData',
      'useAsyncData',
      'useNuxtData',
      'createError',
      'isNuxtError',
      'clearError',
      'showError',
      'useError',
      'getAppManifest',
      'useHydration',
      'getRouteRules',
      'injectHead',
      'onNuxtReady',
      'callOnce',
      'setResponseStatus',
      'prerenderRoutes',
      'useCspNonce',
      'useRequestEvent',
      'useRequestFetch',
      'isPrerendered',
      'useRequestHeader',
      'useRequestHeaders',
      'useResponseHeader',
      'useLoadingIndicator',
      'useCookie',
      'createUseCookie',
      '$cookie',
      'clearNuxtState',
      'useState',
      'useRequestURL',
      'useRoute',
      'navigateTo',
      'abortNavigation',
      'setPageLayout',
      'defineNuxtComponent',
      'useRuntimeHook',
      'defineUseFetchAddon',
      'defineUseAsyncDataAddon',
    ]
    const skippedComposables: string[] = [
      'addRouteMiddleware',
      'defineNuxtRouteMiddleware',
      'definePayloadReducer',
      'definePayloadReviver',
      'loadPayload',
      'onBeforeRouteLeave',
      'onBeforeRouteUpdate',
      'prefetchComponents',
      'preloadComponents',
      'preloadPayload',
      'preloadRouteComponents',
      'reloadNuxtApp',
      'refreshCookie',
      'onPrehydrate',
      'useFetch',
      'useHead',
      'useHeadSafe',
      'useLazyFetch',
      'useLazyAsyncData',
      'useRouter',
      'useSeoMeta',
      'usePreviewMode',
      'useLayout',
    ]
    expect(Object.keys(composables).sort()).toEqual([...new Set([...testedComposables, ...skippedComposables])].sort())
  })
})

describe('useCspNonce', () => {
  it('reads the nonce from meta[property="csp-nonce"] on the client', () => {
    expect(useCspNonce()).toBeUndefined()
    const meta = document.createElement('meta')
    meta.setAttribute('property', 'csp-nonce')
    meta.setAttribute('nonce', 'RUNTIME_NONCE')
    document.head.append(meta)
    try {
      expect(useCspNonce()).toBe('RUNTIME_NONCE')
    } finally {
      meta.remove()
    }
  })
})

describe('errors', () => {
  it('global nuxt errors', () => {
    const error = useError()
    expect(error.value).toBeUndefined()
    showError('new error')
    expect(error.value).toMatchInlineSnapshot('[HTTPError: new error]')
    clearError()
    expect(error.value).toBe(undefined)
  })

  describe('clearError', () => {
    afterEach(async () => {
      vi.restoreAllMocks()
      await clearError({ redirect: '/' })
    })

    it('should keep the error when the redirect rejects', async () => {
      const middleware = defineNuxtRouteMiddleware((to) => {
        if (to.query.unauthorized !== undefined) {
          throw createError({ status: 401, message: 'unauthorized' })
        }
      })
      onTestFinished(addRouteMiddleware(middleware))

      const original = showError('boom')
      await expect(clearError({ redirect: '/?unauthorized' })).rejects.toThrow('unauthorized')

      expect(useError().value).toBe(original)
      showError('later')
      expect(useError().value).toBe(original)
    })

    it('should keep the error when the redirect is aborted', async () => {
      const middleware = defineNuxtRouteMiddleware((to) => {
        if (to.query.abort !== undefined) {
          return abortNavigation()
        }
      })
      onTestFinished(addRouteMiddleware(middleware))

      const original = showError('boom')
      await clearError({ redirect: '/?abort' })

      expect(useError().value).toBe(original)
      showError('later')
      expect(useError().value).toBe(original)
    })

    it('should only remove the dev error overlay once the error is cleared', async () => {
      vi.stubGlobal('__TEST_DEV__', true)
      onTestFinished(() => { vi.unstubAllGlobals() })
      const middleware = defineNuxtRouteMiddleware((to) => {
        if (to.query.abort !== undefined) {
          return abortNavigation()
        }
        if (to.query.forbidden !== undefined) {
          throw createError({ status: 403, message: 'forbidden', fatal: true })
        }
      })
      onTestFinished(addRouteMiddleware(middleware))
      const overlay = document.body.appendChild(document.createElement('nuxt-error-overlay'))
      onTestFinished(() => overlay.remove())

      showError('boom')
      await clearError({ redirect: '/?abort' })
      expect(overlay.isConnected).toBe(true)

      await expect(clearError({ redirect: '/?forbidden' })).rejects.toThrow('forbidden')
      expect(useError().value).toMatchObject({ message: 'forbidden' })
      expect(overlay.isConnected).toBe(true)

      await clearError()
      expect(overlay.isConnected).toBe(false)
    })

    it('should call `app:error:cleared` once for a successful redirect', async () => {
      const calls: unknown[] = []
      onTestFinished(useNuxtApp().hook('app:error:cleared', (options) => { calls.push(options) }))

      showError('boom')
      await clearError({ redirect: '/?cleared' })

      expect(useError().value).toBeUndefined()
      expect(calls).toEqual([{ redirect: '/?cleared' }])
    })

    it('should keep an error shown by an `app:error:cleared` listener', async () => {
      const shown: unknown[] = []
      onTestFinished(useNuxtApp().hook('app:error:cleared', () => { shown.push(showError('replacement')) }))

      showError('boom')
      await clearError()
      expect(shown).toHaveLength(1)
      expect(useError().value).toBe(shown[0])

      showError('later')
      expect(useError().value).toBe(shown[0])
    })

    it('should clear the error when another navigation supersedes a pending redirect', async () => {
      let release: (() => void) | undefined
      const middleware = defineNuxtRouteMiddleware((to) => {
        if (to.query.pending !== undefined) {
          return new Promise<void>((resolve) => { release = resolve })
        }
      })
      onTestFinished(addRouteMiddleware(middleware))

      const calls: unknown[] = []
      onTestFinished(useNuxtApp().hook('app:error:cleared', (options) => { calls.push(options) }))

      showError('boom')
      const settled = clearError({ redirect: '/?pending' })
      await vi.waitFor(() => expect(release).toBeDefined())

      await useRouter().push('/?other')
      expect(useError().value).toBeUndefined()

      release!()
      await settled
      expect(useError().value).toBeUndefined()
      expect(calls).toEqual([{ redirect: '/?pending' }])
    })

    it('should stop letting `showError` replace the error once a cancelled redirect settles', async () => {
      let release: (() => void) | undefined
      const middleware = defineNuxtRouteMiddleware((to) => {
        if (to.query.pending !== undefined) {
          return new Promise<void>((resolve) => { release = resolve })
        }
        if (to.query.abort !== undefined) {
          return false
        }
      })
      onTestFinished(addRouteMiddleware(middleware))

      const original = showError('boom')
      const settled = clearError({ redirect: '/?pending' })
      await vi.waitFor(() => expect(release).toBeDefined())

      const failure = await useRouter().push('/?abort')
      expect(isNavigationFailure(failure, NavigationFailureType.aborted)).toBe(true)
      release!()
      await settled

      expect(useError().value).toBe(original)
      showError('later')
      expect(useError().value).toBe(original)
    })

    it('should keep the error until the redirect settles, replacing it only with the first error shown meanwhile', async () => {
      let release: (() => void) | undefined
      const middleware = defineNuxtRouteMiddleware((to) => {
        if (to.query.pending !== undefined) {
          return new Promise<void>((resolve) => { release = resolve })
        }
      })
      onTestFinished(addRouteMiddleware(middleware))

      showError('boom')
      const settled = clearError({ redirect: '/?pending' })
      await vi.waitFor(() => expect(release).toBeDefined())
      expect(useError().value).toMatchObject({ message: 'boom' })

      showError('replacement')
      showError('later')
      expect(useError().value).toMatchObject({ message: 'replacement' })

      release!()
      await settled
      expect(useError().value).toBeUndefined()
    })

    it('should keep the error until a superseding redirect settles', async () => {
      const pending: Record<string, () => void> = {}
      const middleware = defineNuxtRouteMiddleware((to) => {
        const key = to.query.pending as string | undefined
        if (key) {
          return new Promise<void>((resolve) => { pending[key] = resolve })
        }
      })
      onTestFinished(addRouteMiddleware(middleware))

      showError('boom')
      const first = clearError({ redirect: '/?pending=first' })
      await vi.waitFor(() => expect(pending.first).toBeDefined())
      const second = clearError({ redirect: '/?pending=second' })
      await vi.waitFor(() => expect(pending.second).toBeDefined())

      pending.first!()
      await first
      expect(useError().value).toMatchObject({ message: 'boom' })

      showError('replacement')
      expect(useError().value).toMatchObject({ message: 'replacement' })

      pending.second!()
      await second
      expect(useError().value).toBeUndefined()
    })

    it('should notify `app:error:cleared` of a redirect that supersedes a pending one', async () => {
      const pending: Record<string, () => void> = {}
      const middleware = defineNuxtRouteMiddleware((to) => {
        const key = to.query.pending as string | undefined
        if (key) {
          return new Promise<void>((resolve) => { pending[key] = resolve })
        }
      })
      onTestFinished(addRouteMiddleware(middleware))

      const calls: unknown[] = []
      onTestFinished(useNuxtApp().hook('app:error:cleared', (options) => { calls.push(options) }))

      showError('boom')
      const first = clearError({ redirect: '/?pending=first' })
      await vi.waitFor(() => expect(pending.first).toBeDefined())
      const second = clearError({ redirect: '/?pending=second' })
      await vi.waitFor(() => expect(pending.second).toBeDefined())

      pending.first!()
      await first
      pending.second!()
      await second

      expect(calls).toEqual([{ redirect: '/?pending=first' }, { redirect: '/?pending=second' }])
    })

    it('should notify `app:error:cleared` of an explicit clear while a redirect is pending', async () => {
      let release: (() => void) | undefined
      const middleware = defineNuxtRouteMiddleware((to) => {
        if (to.query.pending !== undefined) {
          return new Promise<void>((resolve) => { release = resolve })
        }
      })
      onTestFinished(addRouteMiddleware(middleware))

      const calls: unknown[] = []
      onTestFinished(useNuxtApp().hook('app:error:cleared', (options) => { calls.push(options) }))

      showError('boom')
      const redirected = clearError({ redirect: '/?pending' })
      await vi.waitFor(() => expect(release).toBeDefined())

      await clearError()
      expect(useError().value).toBeUndefined()

      release!()
      await redirected

      expect(calls).toEqual([{ redirect: '/?pending' }, {}])
    })

    it('should keep a fatal error raised while redirecting', async () => {
      const middleware = defineNuxtRouteMiddleware((to) => {
        if (to.query.forbidden !== undefined) {
          throw createError({ status: 403, message: 'forbidden', fatal: true })
        }
      })
      onTestFinished(addRouteMiddleware(middleware))

      await useRouter().replace('/?from')
      showError('boom')
      await expect(clearError({ redirect: '/?forbidden' })).rejects.toThrow('forbidden')

      expect(useError().value).toMatchObject({ status: 403, message: 'forbidden' })
    })
  })

  describe('hook rejections', () => {
    afterEach(async () => {
      vi.restoreAllMocks()
      await clearError()
    })

    it('should log rather than leave unhandled a rejection from `app:error`', async () => {
      const consoleError = vi.spyOn(console, 'error').mockImplementation(() => {})
      const hookError = new Error('hook failed')
      onTestFinished(useNuxtApp().hook('app:error', () => { throw hookError }))

      showError('boom')
      await flushPromises()

      expect(useError().value).toMatchObject({ message: 'boom' })
      expect(consoleError).toHaveBeenCalledWith('[nuxt] Error in `app:error` hook', hookError)
    })

    it('should log rather than leave unhandled a rejection from `app:error:cleared`', async () => {
      const consoleError = vi.spyOn(console, 'error').mockImplementation(() => {})
      const hookError = new Error('hook failed')
      const off = useNuxtApp().hook('app:error:cleared', () => { throw hookError })

      showError('boom')
      await clearError()
      off()
      await flushPromises()

      expect(useError().value).toBeUndefined()
      expect(consoleError).toHaveBeenCalledWith('[nuxt] Error in `app:error:cleared` hook', hookError)
    })
  })

  describe('_showErrorUnlessCrawler', () => {
    afterEach(async () => {
      vi.unstubAllGlobals()
      vi.restoreAllMocks()
      await clearError()
    })

    it('shows the error page for a regular user agent', async () => {
      vi.stubGlobal('navigator', { userAgent: 'Mozilla/5.0' })
      const error = useError()
      await _showErrorUnlessCrawler(useNuxtApp(), new Error('chunk failed'))
      expect(error.value).toMatchInlineSnapshot('[HTTPError: chunk failed]')
    })

    it('suppresses the error page and fires `app:error` for a crawler', async () => {
      vi.stubGlobal('navigator', { userAgent: 'Mozilla/5.0 (compatible; Googlebot/2.1; +http://www.google.com/bot.html)' })
      vi.spyOn(console, 'error').mockImplementation(() => {})
      const appError = vi.fn()
      const nuxtApp = useNuxtApp()
      const off = nuxtApp.hook('app:error', appError)

      const error = useError()
      await _showErrorUnlessCrawler(nuxtApp, new Error('chunk failed'))

      expect(error.value).toBeUndefined()
      expect(appError).toHaveBeenCalledWith(expect.objectContaining({ message: 'chunk failed' }))
      off()
    })
  })
})

describe('onNuxtReady', () => {
  function stubIdleCallback (isHydrating: boolean, implementation?: typeof idleCallback.requestIdleCallback) {
    const nuxtApp = useNuxtApp()
    const wasHydrating = nuxtApp.isHydrating
    nuxtApp.isHydrating = isHydrating
    const requestIdleCallback = vi.spyOn(idleCallback, 'requestIdleCallback')
    if (implementation) {
      requestIdleCallback.mockImplementation(implementation)
    }
    onTestFinished(() => {
      nuxtApp.isHydrating = wasHydrating
      requestIdleCallback.mockRestore()
    })
    return { nuxtApp, requestIdleCallback }
  }

  const runIdle: typeof idleCallback.requestIdleCallback = (cb) => { cb({ didTimeout: true, timeRemaining: () => 0 }); return 0 }

  it('should call callback once nuxt is hydrated', async () => {
    const fn = vi.fn()
    onNuxtReady(fn)
    await new Promise(resolve => setTimeout(resolve, 1))
    expect(fn).toHaveBeenCalled()
  })

  it('should pass the timeout to requestIdleCallback', () => {
    const { requestIdleCallback } = stubIdleCallback(false, runIdle)
    const fn = vi.fn()
    onNuxtReady(fn, { timeout: 500 })
    expect(requestIdleCallback).toHaveBeenCalledWith(expect.any(Function), { timeout: 500 })
    expect(fn).toHaveBeenCalledOnce()
  })

  it('should pass the timeout to requestIdleCallback after hydration', async () => {
    const { nuxtApp, requestIdleCallback } = stubIdleCallback(true, runIdle)
    const fn = vi.fn()
    onNuxtReady(fn, { timeout: 500 })
    expect(requestIdleCallback).not.toHaveBeenCalled()
    await nuxtApp.hooks.callHook('app:suspense:resolve')
    expect(requestIdleCallback).toHaveBeenCalledWith(expect.any(Function), { timeout: 500 })
    expect(fn).toHaveBeenCalledOnce()
  })

  it('should not schedule the callback if the signal is already aborted', () => {
    const { requestIdleCallback } = stubIdleCallback(false)
    onNuxtReady(() => {}, { signal: AbortSignal.abort() })
    expect(requestIdleCallback).not.toHaveBeenCalled()
  })

  it('should not run the callback if the signal is aborted during hydration', async () => {
    const { nuxtApp } = stubIdleCallback(true, runIdle)
    const fn = vi.fn()
    const controller = new AbortController()
    onNuxtReady(fn, { signal: controller.signal })
    controller.abort()
    await nuxtApp.hooks.callHook('app:suspense:resolve')
    expect(fn).not.toHaveBeenCalled()
  })

  it('should not run the callback if the signal is aborted while waiting for idle', () => {
    let idle: IdleRequestCallback | undefined
    stubIdleCallback(false, (cb) => { idle = cb; return 0 })
    const fn = vi.fn()
    const controller = new AbortController()
    onNuxtReady(fn, { signal: controller.signal })
    controller.abort()
    expect(idle).toBeDefined()
    idle?.({ didTimeout: false, timeRemaining: () => 50 })
    expect(fn).not.toHaveBeenCalled()
  })
})

describe('ssr composables', () => {
  it('work on client', () => {
    expect(setResponseStatus(useRequestEvent()!)).toBeUndefined()
    expect(useRequestEvent()).toBeUndefined()
    expect(useRequestFetch()).toEqual($fetch)
    expect(useRequestHeaders()).toEqual({})
    expect(prerenderRoutes('/')).toBeUndefined()
    expect(useResponseHeader('x-test').value).toBeUndefined()
  })
})

describe('useHydration', () => {
  let nuxtApp: ReturnType<typeof useNuxtApp>
  let initialState: { appCreated: boolean | undefined, isHydrating: boolean | undefined }

  beforeEach(() => {
    nuxtApp = useNuxtApp()
    initialState = {
      appCreated: nuxtApp._appCreated,
      isHydrating: nuxtApp.isHydrating,
    }
  })

  afterEach(() => {
    nuxtApp._appCreated = initialState.appCreated
    nuxtApp.isHydrating = initialState.isHydrating
    delete nuxtApp.payload.key
  })

  it('should hydrate value from payload', async () => {
    nuxtApp._appCreated = false
    let val: any
    useHydration('key', () => {}, (fromPayload) => { val = fromPayload })
    expect(val).toBeUndefined()

    nuxtApp.payload.key = 'from payload'
    await nuxtApp.hooks.callHook('app:created', nuxtApp.vueApp)
    expect(val).toBe('from payload')
  })

  it('should hydrate immediately when registered during hydration after the app has been created', async () => {
    nuxtApp._appCreated = false
    await nuxtApp.hooks.callHook('app:created', nuxtApp.vueApp)
    nuxtApp.isHydrating = true
    nuxtApp.payload.key = 'late registration'

    let val: any
    useHydration('key', () => {}, (fromPayload) => { val = fromPayload })
    expect(val).toBe('late registration')
  })

  it('should not apply the initial payload when registered after hydration', async () => {
    nuxtApp._appCreated = false
    await nuxtApp.hooks.callHook('app:created', nuxtApp.vueApp)
    nuxtApp.isHydrating = false
    nuxtApp.payload.key = 'stale'

    const set = vi.fn()
    useHydration('key', () => {}, set)
    await nuxtApp.hooks.callHook('app:created', nuxtApp.vueApp)
    expect(set).not.toHaveBeenCalled()
  })
})

describe('useState', () => {
  // be sure to not have colliding keys in tests
  afterEach(() => {
    clearNuxtState(undefined, { reset: false })
  })

  it('expect providing only init function to use autoKey default', () => {
    expect(useState(() => 'default').value).toBe('default')
  })

  it('expect state in nuxtApp payload to be registered', () => {
    useState('key', () => 'value')
    expect(Object.entries(useNuxtApp().payload.state)).toContainEqual(['$skey', 'value'])
  })

  it('expect state to be a plain ref and not nested', () => {
    const state1 = useState('key', () => ref({
      test: 1,
    }))
    expect(isRef(state1)).toBeTruthy()
    expect(isRef(state1.value)).toBeFalsy()
  })

  it('expect same state is provided with the same ref', () => {
    const state1 = useState('key', () => ref({
      test: 1,
    }))
    const state2 = useState('key', () => ref({
      test: 2,
    }))
    state1.value.test = 3
    expect(state1.value).toBe(state2.value)
  })

  it('should not trigger parent re-renders when a child calling useState with init unmounts', async () => {
    const Child = defineComponent({
      setup () {
        useState('remount-child-state', () => 0)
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
})

describe('clearNuxtState', () => {
  // be sure to not have colliding keys in tests
  afterEach(() => {
    clearNuxtState(undefined, { reset: false })
  })

  it('expect state in payload for single key to be removed', () => {
    const key = 'clearNuxtState-test'
    const state = useState(key, () => 'test')
    expect(state.value).toBe('test')
    clearNuxtState(key)
    expect(state.value).toBe('test')
  })

  it('expect state in payload for array of keys to be removed', () => {
    const key1 = 'clearNuxtState-test'
    const key2 = 'clearNuxtState-test2'
    const state1 = useState(key1, () => 'test')
    const state2 = useState(key2, () => 'test')
    expect(state1.value).toBe('test')
    expect(state2.value).toBe('test')
    clearNuxtState([key1, 'other'])
    expect(state1.value).toBe('test')
    expect(state2.value).toBe('test')
    clearNuxtState([key1, key2])
    expect(state1.value).toBe('test')
    expect(state2.value).toBe('test')
  })

  it('expect state in payload for function to be removed', () => {
    const key = 'clearNuxtState-test'
    const state = useState(key, () => 'test')
    expect(state.value).toBe('test')
    clearNuxtState(() => false)
    expect(state.value).toBe('test')
    clearNuxtState(k => k === key)
    expect(state.value).toBe('test')
  })

  it('expect all states to be removed when no key is provided', () => {
    const state1 = useState('clearNuxtState-test', () => 'test')
    const state2 = useState('clearNuxtState-test2', () => 'test')
    expect(state1.value).toBe('test')
    expect(state2.value).toBe('test')
    clearNuxtState(undefined)
    expect(state1.value).toBe('test')
    expect(state2.value).toBe('test')
  })

  it('expect state in payload for single key to reset', () => {
    const key = 'clearNuxtState-test'
    const state = useState(key, () => 'test')
    state.value = 'test-2'
    expect(state.value).toBe('test-2')
    clearNuxtState(key, { reset: true })
    expect(state.value).toBe('test')
  })

  it('expect state in payload for array of keys to reset ', () => {
    const key1 = 'clearNuxtState-test'
    const key2 = 'clearNuxtState-test2'
    const state1 = useState(key1, () => 'test')
    const state2 = useState(key2, () => 'test')
    expect(state1.value).toBe('test')
    expect(state2.value).toBe('test')
    state1.value = 'test-2'
    state2.value = 'test-2'
    clearNuxtState([key1, 'other'], { reset: true })
    expect(state1.value).toBe('test')
    expect(state2.value).toBe('test-2')
    clearNuxtState([key1, key2], { reset: true })
    expect(state1.value).toBe('test')
    expect(state2.value).toBe('test')
  })

  it('expect ref-initialised state to reset', () => {
    const key = 'clearNuxtState-ref'
    const state = useState(key, () => ref('test'))
    state.value = 'test-2'
    clearNuxtState(key, { reset: true })
    expect(state.value).toBe('test')
  })

  it('expect ref-initialised state to clear', () => {
    const key = 'clearNuxtState-ref-2'
    const state = useState(key, () => ref('test'))
    clearNuxtState(key, { reset: false })
    expect(state.value).toBeUndefined()
  })

  it('expect state in payload for function to reset', () => {
    const key = 'clearNuxtState-test'
    const state = useState(key, () => 'test')
    expect(state.value).toBe('test')
    clearNuxtState(() => false, { reset: true })
    expect(state.value).toBe('test')
    state.value = 'test-2'
    clearNuxtState(k => k === key, { reset: true })
    expect(state.value).toBe('test')
  })

  it('expect all states to reset when no key is provided', () => {
    const state1 = useState('clearNuxtState-test', () => 'test')
    const state2 = useState('clearNuxtState-test2', () => 'test')
    state1.value = 'test-2'
    state2.value = 'test-2'
    expect(state1.value).toBe('test-2')
    expect(state2.value).toBe('test-2')
    clearNuxtState(undefined, { reset: true })
    expect(state1.value).toBe('test')
    expect(state2.value).toBe('test')
  })

  it('expect fetching state twice to reset both', () => {
    const state1 = useState('clearNuxtState-test', () => 'test')
    const state2 = useState('clearNuxtState-test', () => 'test')
    state1.value = 'test-2'
    expect(state1.value).toBe('test-2')
    expect(state2.value).toBe('test-2')
    clearNuxtState(undefined, { reset: true })
    expect(state1.value).toBe('test')
    expect(state2.value).toBe('test')
  })

  it('expect fetching state after reset has init value', () => {
    const state1 = useState('clearNuxtState-test', () => 'test')
    state1.value = 'test-2'
    expect(state1.value).toBe('test-2')
    const state2 = useState('clearNuxtState-test', () => 'test')
    expect(state2.value).toBe('test-2')
    clearNuxtState(undefined, { reset: true })
    expect(state1.value).toBe('test')
    const state3 = useState('clearNuxtState-test', () => 'test')
    expect(state3.value).toBe('test')
  })

  it('should release init functions when the registering scope is disposed', () => {
    const nuxtApp = useNuxtApp()
    const key = 'clearNuxtState-scoped'
    const scope1 = effectScope()
    const scope2 = effectScope()
    const state = scope1.run(() => useState(key, () => 'first'))!
    scope2.run(() => useState(key, () => 'second'))

    scope1.stop()
    state.value = 'changed'
    clearNuxtState(key, { reset: true })
    expect(state.value).toBe('second')

    scope2.stop()
    expect(nuxtApp._state[`$s${key}`]).toBeUndefined()
    clearNuxtState(key, { reset: true })
    expect(state.value).toBeUndefined()
  })

  it('should retain a shared init function until its last registering scope is disposed', () => {
    const key = 'clearNuxtState-shared'
    const init = () => 'default'
    const scope1 = effectScope()
    const scope2 = effectScope()
    const state = scope1.run(() => useState(key, init))!
    scope2.run(() => useState(key, init))

    scope1.stop()
    state.value = 'changed'
    clearNuxtState(key, { reset: true })
    expect(state.value).toBe('default')

    scope2.stop()
    clearNuxtState(key, { reset: true })
    expect(state.value).toBeUndefined()
  })

  it('should register one init function per key for each scope', () => {
    const nuxtApp = useNuxtApp()
    const key = 'clearNuxtState-repeated'
    const scope = effectScope()
    const state = scope.run(() => useState(key, () => 'first'))!
    for (let i = 0; i < 3; i++) {
      scope.run(() => useState(key, () => `call-${i}`))
    }
    useState(key, () => 'unscoped')
    useState(key, () => 'unscoped-2')

    expect(nuxtApp._state[`$s${key}`]?.size).toBe(2)
    state.value = 'changed'
    clearNuxtState(key, { reset: true })
    expect(state.value).toBe('first')
    scope.stop()
    clearNuxtState(key, { reset: true })
    expect(state.value).toBe('unscoped')
  })

  it('should only enumerate useState keys, ignoring internal payload.state entries', () => {
    const nuxtApp = useNuxtApp()
    // Simulate internal state entries that don't use the useState prefix
    nuxtApp.payload.state._layout = 'default'
    nuxtApp.payload.state._layoutProps = { foo: 'bar' }

    const state = useState('clearNuxtState-test', () => 'test')
    expect(state.value).toBe('test')

    const matchedKeys: string[] = []
    clearNuxtState((key) => {
      matchedKeys.push(key)
      return true
    })

    // Filter function should only receive actual useState keys, not garbled internal keys
    expect(matchedKeys).not.toContain('ayout')
    expect(matchedKeys).not.toContain('ayoutProps')
    expect(matchedKeys).toContain('clearNuxtState-test')

    // Internal state entries should not be affected
    expect(nuxtApp.payload.state._layout).toBe('default')
    expect(nuxtApp.payload.state._layoutProps).toEqual({ foo: 'bar' })

    // Clean up
    delete nuxtApp.payload.state._layout
    delete nuxtApp.payload.state._layoutProps
  })

  it('removes the key from payload.state rather than setting it to undefined', () => {
    const nuxtApp = useNuxtApp()
    const key = 'clearNuxtState-test'
    useState(key, () => 'test')
    expect(`$s${key}` in nuxtApp.payload.state).toBe(true)

    clearNuxtState(key, { reset: false })

    expect(`$s${key}` in nuxtApp.payload.state).toBe(false)
  })
})

describe('url', () => {
  it('useRequestURL', () => {
    const url = useRequestURL()
    expect(url).toMatchInlineSnapshot('"http://localhost:3000/"')
    expect(url.hostname).toMatchInlineSnapshot('"localhost"')
    expect(url.port).toMatchInlineSnapshot('"3000"')
    expect(url.protocol).toMatchInlineSnapshot('"http:"')
  })
})

describe('loading state', () => {
  it('expect loading state to be changed by hooks', async () => {
    vi.useFakeTimers()
    const nuxtApp = useNuxtApp()
    const { isLoading } = useLoadingIndicator()
    vi.advanceTimersToNextTimer()
    expect(isLoading.value).toBeFalsy()
    await nuxtApp.callHook('page:loading:start')
    vi.advanceTimersToNextTimer()
    expect(isLoading.value).toBeTruthy()

    await nuxtApp.callHook('page:loading:end')
    vi.advanceTimersToNextTimer()
    expect(isLoading.value).toBeFalsy()
    vi.useRealTimers()
  })

  it('expect loading state to be changed by force starting/stoping', async () => {
    vi.useFakeTimers()
    const nuxtApp = useNuxtApp()
    const { isLoading, start, finish } = useLoadingIndicator()
    expect(isLoading.value).toBeFalsy()
    await nuxtApp.callHook('page:loading:start')
    vi.advanceTimersToNextTimer()
    expect(isLoading.value).toBeTruthy()
    start()
    expect(isLoading.value).toBeTruthy()
    finish()
    vi.advanceTimersToNextTimer()
    expect(isLoading.value).toBeFalsy()
    vi.useRealTimers()
  })

  it('expect error from loading state to be changed by finish({ error: true })', async () => {
    vi.useFakeTimers()
    const nuxtApp = useNuxtApp()
    const { error, start, finish } = useLoadingIndicator()
    expect(error.value).toBeFalsy()
    await nuxtApp.callHook('page:loading:start')
    start()
    finish({ error: true })
    expect(error.value).toBeTruthy()
    start()
    expect(error.value).toBeFalsy()
    finish()
    vi.useRealTimers()
  })

  it('expect state from set opts: { force: true }', async () => {
    vi.useFakeTimers()
    const nuxtApp = useNuxtApp()
    const { isLoading, start, finish, set } = useLoadingIndicator()
    await nuxtApp.callHook('page:loading:start')
    start({ force: true })
    expect(isLoading.value).toBeTruthy()
    finish()
    vi.advanceTimersToNextTimer()
    expect(isLoading.value).toBeFalsy()
    set(0, { force: true })
    expect(isLoading.value).toBeTruthy()
    set(100, { force: true })
    expect(isLoading.value).toBeFalsy()
    vi.useRealTimers()
  })

  it('clears a pending hide timeout when setting progress', () => {
    vi.useFakeTimers()
    const { clear, finish, isLoading, set } = useLoadingIndicator()

    try {
      finish()
      vi.advanceTimersByTime(100)
      set(30, { force: true })
      clear()
      vi.advanceTimersByTime(400)

      expect(isLoading.value).toBe(true)
    } finally {
      finish({ force: true })
      vi.useRealTimers()
    }
  })

  it('clears a pending reset timeout when setting progress', () => {
    vi.useFakeTimers()
    const { clear, finish, progress, set } = useLoadingIndicator()

    try {
      finish()
      vi.advanceTimersByTime(500)
      set(30, { force: true })
      clear()
      vi.advanceTimersByTime(400)

      expect(progress.value).toBe(30)
    } finally {
      finish({ force: true })
      vi.useRealTimers()
    }
  })
})

describe.skipIf(!isTestingAppManifest)('app manifests', () => {
  it('getAppManifest', async () => {
    const manifest = await getAppManifest()
    // @ts-expect-error timestamp is not optional
    delete manifest.timestamp
    expect(manifest).toMatchInlineSnapshot(`
      {
        "id": "test",
        "matcher": {
          "dynamic": {},
          "static": {
            "/cafÉ": {
              "redirect": "/accented-target",
            },
            "/pre-encoded/%E6%B5%8B%E8%AF%95": {
              "redirect": "/pre-encoded-target",
            },
            "/pre/test": {
              "redirect": "/",
            },
            "/specific-prerendered": {
              "prerender": true,
            },
            "/unicode/测试": {
              "ssr": false,
            },
            "/测试": {
              "redirect": "/unicode-target",
            },
          },
          "wildcard": {
            "/isr": {
              "isr": 60,
            },
            "/pre": {
              "prerender": true,
            },
            "/pre/spa": {
              "prerender": true,
              "ssr": false,
            },
            "/unicode": {
              "ssr": true,
            },
          },
        },
        "prerendered": [],
      }
    `)
  })
  it('getRouteRules', () => {
    expect(getRouteRules({ path: '/' })).toMatchInlineSnapshot(`
      {
        "ssr": true,
      }
    `)
    expect(getRouteRules({ path: '/pre' })).toMatchInlineSnapshot(`
      {
        "prerender": true,
        "ssr": true,
      }
    `)
    expect(getRouteRules({ path: '/pre/spa/thing' })).toMatchInlineSnapshot(`
      {
        "prerender": true,
        "ssr": false,
      }
    `)
    expect(getRouteRules({ path: '/pre/test' })).toMatchInlineSnapshot(`
      {
        "prerender": true,
        "redirect": "/",
        "ssr": true,
      }
    `)
  })
  it('matches route-rule casing consistently with vue-router', () => {
    const spaRules = getRouteRules({ path: '/Pre/spa/thing' })
    const redirectRules = getRouteRules({ path: '/PRE/test' })

    expect(spaRules).not.toHaveProperty('prerender')
    expect(redirectRules).not.toHaveProperty('redirect')
  })
})

describe('unicode route rules', () => {
  it('applies a decoded rule key to the encoded request path', () => {
    for (const path of ['/测试', `/${encodeURIComponent('测试')}`, `/${encodeURIComponent('测试').toLowerCase()}`]) {
      expect(getRouteRules({ path }), path).toMatchObject({ redirect: '/unicode-target' })
    }
  })

  it('prefers a specific unicode rule over a catch-all covering the same key', () => {
    for (const path of ['/unicode/测试', `/unicode/${encodeURIComponent('测试')}`]) {
      expect(getRouteRules({ path }), path).toMatchObject({ ssr: false })
    }
  })

  it('applies a rule key authored in encoded form', () => {
    for (const path of [`/pre-encoded/${encodeURIComponent('测试')}`, '/pre-encoded/测试']) {
      expect(getRouteRules({ path }), path).toMatchObject({ redirect: '/pre-encoded-target' })
    }
  })

  it('applies a rule key whose casing matches the request exactly', () => {
    for (const path of ['/cafÉ', `/caf${encodeURIComponent('É')}`]) {
      expect(getRouteRules({ path }), path).toMatchObject({ redirect: '/accented-target' })
    }
    for (const path of ['/café', `/caf${encodeURIComponent('é')}`]) {
      expect(getRouteRules({ path }), path).not.toHaveProperty('redirect')
    }
  })
})

describe('encoded slash route rules', () => {
  it('applies rules for the path with encoded slashes as separators', () => {
    for (const path of ['/pre%2Ftest', '/pre%2ftest']) {
      expect(getRouteRules({ path }), path).toMatchObject({ prerender: true, redirect: '/' })
    }
    for (const path of ['/pre/spa%2Fthing', '/pre%2Fspa%2Fthing']) {
      expect(getRouteRules({ path }), path).toMatchObject({ ssr: false })
    }
  })

  it('applies rules for the path with each run of slashes collapsed', () => {
    for (const path of ['//pre/test', '///pre/test', '/%2Fpre/test', '/%2Fpre%2F%2Ftest']) {
      expect(getRouteRules({ path }), path).toMatchObject({ prerender: true, redirect: '/' })
    }
    expect(getRouteRules({ path: '/pre//spa/thing' })).toMatchObject({ ssr: false })
  })

  it('does not treat a double-encoded slash as a separator', () => {
    expect(getRouteRules({ path: '/pre%252Ftest' })).not.toHaveProperty('redirect')
  })
})

describe('compiled route rules', () => {
  it('isPrerendered', async () => {
    expect(await isPrerendered('/specific-prerendered')).toBeTruthy()
    expect(await isPrerendered('/prerendered/test')).toBeFalsy()
    expect(await isPrerendered('/test')).toBeFalsy()
    expect(await isPrerendered('/pre/test')).toBeFalsy()
    expect(await isPrerendered('/pre/thing')).toBeTruthy()
    expect(await isPrerendered('/pre/spa/thing')).toBeTruthy()
  })

  it('should determine if payload should be loaded based on route rules', async () => {
    // wildcard routes with prerender: true should load payloads
    const shouldLoadPre = await shouldLoadPayload('/pre/thing')
    expect(shouldLoadPre).toBe(true)

    // prerendered routes with ssr: false should not load payloads
    const shouldLoadSpaPre = await shouldLoadPayload('/pre/spa/thing')
    expect(shouldLoadSpaPre).toBe(false)

    // specific prerendered routes should load payloads
    const shouldLoadSpecific = await shouldLoadPayload('/specific-prerendered')
    expect(shouldLoadSpecific).toBe(true)

    // routes with redirect should not load payloads
    const redirectRoute = getRouteRules({ path: '/pre/test' })
    expect(redirectRoute.redirect).toBe('/')
    const shouldLoadRedirect = await shouldLoadPayload('/pre/test')
    expect(shouldLoadRedirect).toBe(false)
  })

  it('should only use `force-cache` for immutable prerendered payloads', async () => {
    const fetchSpy = vi.spyOn(globalThis, 'fetch').mockImplementation(() => Promise.resolve(new Response('{"payload":[{"data":1},{}]}')))
    try {
      await loadPayload('/pre/thing')
      expect(fetchSpy.mock.calls[0]![1]).toMatchObject({ cache: 'force-cache' })

      // cached (isr/swr/cache) payloads can change within a deploy, so the browser cache must be revalidated
      await loadPayload('/isr/thing')
      expect(fetchSpy.mock.calls[1]![1]).toMatchObject({ cache: 'default' })

      await loadPayload('/isr/thing?page=2')
      expect(fetchSpy.mock.calls[2]![1]).toMatchObject({ cache: 'default' })
    } finally {
      fetchSpy.mockRestore()
    }
  })

  it('should match route rules once per payload load', async () => {
    const fetchSpy = vi.spyOn(globalThis, 'fetch').mockImplementation(() => Promise.resolve(new Response('{"payload":[{"data":1},{}]}')))
    try {
      routeRulesMatcher.calls = 0
      await loadPayload('/pre/matched', { fresh: true })
      expect(fetchSpy).toHaveBeenCalledOnce()
      expect(routeRulesMatcher.calls).toBe(1)
    } finally {
      fetchSpy.mockRestore()
    }
  })

  it('should add a single preload link per payload', async () => {
    const links = () => [...document.head.querySelectorAll<HTMLLinkElement>('link[href*="/pre/preloaded/_payload.json"]')]

    const first = preloadPayload('/pre/preloaded')
    const second = preloadPayload('/pre/preloaded')
    await vi.waitFor(() => expect(links()).toHaveLength(1))
    links()[0]!.dispatchEvent(new Event('load'))
    await Promise.all([first, second])
    expect(links()).toHaveLength(0)

    const retried = preloadPayload('/pre/preloaded')
    await vi.waitFor(() => expect(links()).toHaveLength(1))
    links()[0]!.dispatchEvent(new Event('load'))
    await retried
    expect(links()).toHaveLength(0)
  })

  it('should retry a payload preload that failed', async () => {
    const links = () => [...document.head.querySelectorAll<HTMLLinkElement>('link[href*="/pre/unreachable/_payload.json"]')]

    const failed = preloadPayload('/pre/unreachable')
    await vi.waitFor(() => expect(links()).toHaveLength(1))
    links()[0]!.dispatchEvent(new Event('error'))
    await expect(failed).rejects.toBeUndefined()
    expect(links()).toHaveLength(0)

    const retried = preloadPayload('/pre/unreachable')
    await vi.waitFor(() => expect(links()).toHaveLength(1))
    links()[0]!.dispatchEvent(new Event('load'))
    await retried
    expect(links()).toHaveLength(0)
  })
})

describe('useRuntimeHook', () => {
  it('types work', () => {
    withAllowedLogs(() => effectScope().run(() => {
      // @ts-expect-error should not allow unknown hooks
      useRuntimeHook('test', () => {})
      useRuntimeHook('app:beforeMount', (_app) => {
        // @ts-expect-error argument should be typed
        _app = 'test'
      })
    }), [])
  })

  it('should call hooks', async () => {
    const nuxtApp = useNuxtApp()
    let called = 1
    const wrapper = await mountSuspended(defineNuxtComponent({
      setup () {
        useRuntimeHook('test-hook' as any, () => {
          called++
        })
      },
      render: () => h('div', 'hi there'),
    }))
    expect(called).toBe(1)
    await nuxtApp.callHook('test-hook' as any)
    expect(called).toBe(2)
    wrapper.unmount()
    await nuxtApp.callHook('test-hook' as any)
    expect(called).toBe(2)
  })
})

describe('routing utilities: `navigateTo`', () => {
  let nuxtApp: ReturnType<typeof useNuxtApp>
  let router: ReturnType<typeof useRouter>

  beforeEach(() => {
    nuxtApp = useNuxtApp()
    router = useRouter()
  })

  function waitForPageChange () {
    return vi.waitFor(() => new Promise<void>(resolve => nuxtApp.hooks.hookOnce('page:finish', () => resolve())))
  }

  it('matches routes case-sensitively', () => {
    router.addRoute({ name: 'case-sensitive-test', path: '/case-sensitive-test', component: defineComponent({}) })
    expect(router.resolve('/Case-Sensitive-Test').name).not.toBe('case-sensitive-test')
    router.removeRoute('case-sensitive-test')
  })

  it('navigateTo should disallow navigation to external URLs by default', () => {
    withDiagnostics(() => {
      expect(() => navigateTo('https://test.com')).toThrowErrorMatchingInlineSnapshot(`[NUXT_E2001: https://nuxt.com/docs/5.x/errors/e2001]`)
      expect(() => navigateTo('https://test.com', { external: true })).not.toThrow()
      expect(() => navigateTo('/\t/test.com')).toThrow(expect.objectContaining({ code: 'NUXT_E2001' }))
      expect(() => navigateTo('/\n\\test.com')).toThrow(expect.objectContaining({ code: 'NUXT_E2001' }))
      expect(() => navigateTo('https:test.com')).toThrow(expect.objectContaining({ code: 'NUXT_E2001' }))
      expect(() => navigateTo('https:/test.com')).toThrow(expect.objectContaining({ code: 'NUXT_E2001' }))
    }, Array(5).fill('NUXT_E2001'))
  })
  it('navigateTo should disallow navigation to data/script URLs', () => {
    withDiagnostics(() => {
      const urls = [
        ['data:alert("hi")', 'data'],
        ['\0data:alert("hi")', 'data'],
      ]
      for (const [url] of urls) {
        expect(() => navigateTo(url, { external: true })).toThrow(expect.objectContaining({ code: 'NUXT_E2002' }))
      }
    }, ['NUXT_E2002', 'NUXT_E2002'])
  })
  it('navigateTo should disallow opening data/script URLs via the `open` option', () => {
    const open = vi.spyOn(window, 'open').mockImplementation(() => null)
    try {
      withDiagnostics(() => {
        const urls = [
          'javascript:alert("hi")',
          'data:alert("hi")',
          'vbscript:alert("hi")',
          '\0javascript:alert("hi")',
        ]
        for (const url of urls) {
          expect(() => navigateTo(url, { open: { target: '_blank' } })).toThrow(expect.objectContaining({ code: 'NUXT_E2002' }))
        }
        expect(open).not.toHaveBeenCalled()
      }, Array(4).fill('NUXT_E2002'))
    } finally {
      open.mockRestore()
    }
  })
  it('navigateTo should still allow opening safe URLs via the `open` option', () => {
    const open = vi.spyOn(window, 'open').mockImplementation(() => null)
    try {
      expect(() => navigateTo('https://example.com', { external: true, open: { target: '_blank' } })).not.toThrow()
      expect(open).toHaveBeenCalledWith('https://example.com', '_blank', 'noopener=true')
    } finally {
      open.mockRestore()
    }
  })

  it('navigateTo should require `external` to open an external URL', () => {
    const open = vi.spyOn(window, 'open').mockImplementation(() => null)
    try {
      withDiagnostics(() => {
        for (const url of ['https://example.com', '//example.com', '\\\\example.com', 'mailto:test@example.com']) {
          expect(() => navigateTo(url, { open: { target: '_blank' } })).toThrow(expect.objectContaining({ code: 'NUXT_E2001' }))
        }
        expect(open).not.toHaveBeenCalled()
        navigateTo('/relative', { open: { target: '_blank' } })
        expect(open).toHaveBeenCalledWith('/relative', '_blank', 'noopener=true')
      }, Array(4).fill('NUXT_E2001'))
    } finally {
      open.mockRestore()
    }
  })

  it('navigateTo should default `open.target` to `_blank`', () => {
    const open = vi.spyOn(window, 'open').mockImplementation(() => null)
    try {
      navigateTo('https://example.com', { external: true, open: {} })
      expect(open).toHaveBeenCalledWith('https://example.com', '_blank', 'noopener=true')
    } finally {
      open.mockRestore()
    }
  })

  it('navigateTo should let explicit `noopener` override `experimental.defaults.navigateTo`', () => {
    const open = vi.spyOn(window, 'open').mockImplementation(() => null)
    const noopener = navigateToDefaults.noopener
    onTestFinished(() => {
      navigateToDefaults.noopener = noopener
      open.mockRestore()
    })

    navigateTo('https://example.com', { external: true, open: { windowFeatures: { popup: true } } })
    expect(open).toHaveBeenLastCalledWith('https://example.com', '_blank', 'popup=true, noopener=true')

    navigateTo('https://example.com', { external: true, open: { windowFeatures: { noopener: false } } })
    expect(open).toHaveBeenLastCalledWith('https://example.com', '_blank', 'noopener=false')

    navigateToDefaults.noopener = false
    navigateTo('https://example.com', { external: true, open: { windowFeatures: { popup: true } } })
    expect(open).toHaveBeenLastCalledWith('https://example.com', '_blank', 'popup=true')

    navigateTo('https://example.com', { external: true, open: {} })
    expect(open).toHaveBeenLastCalledWith('https://example.com', '_blank', '')
  })

  it('navigateTo should respect app.baseURL when opening internal routes', () => {
    const open = vi.spyOn(window, 'open').mockImplementation(() => null)
    appBaseURL.value = '/docs/'
    try {
      navigateTo('/guide', { open: { target: '_blank' } })
      expect(open).toHaveBeenCalledWith('/docs/guide', '_blank', 'noopener=true')

      navigateTo({ path: '/guide' }, { open: { target: '_blank' } })
      expect(open).toHaveBeenCalledWith('/docs/guide', '_blank', 'noopener=true')

      navigateTo('https://example.com', { external: true, open: { target: '_blank' } })
      expect(open).toHaveBeenCalledWith('https://example.com', '_blank', 'noopener=true')
    } finally {
      appBaseURL.value = undefined
      open.mockRestore()
    }
  })

  it('reloadNuxtApp should disallow paths with data/script URLs', () => {
    withDiagnostics(() => {
      const urls = [
        'javascript:alert("hi")',
        'data:alert("hi")',
        '\0data:alert("hi")',
      ]
      for (const url of urls) {
        expect(() => reloadNuxtApp({ path: url })).toThrow(expect.objectContaining({ code: 'NUXT_E2010' }))
      }
    }, Array(3).fill('NUXT_E2010'))
  })
  it('reloadNuxtApp should disallow cross-origin paths', () => {
    withDiagnostics(() => {
      const urls = [
        '//evil.com',
        'https://evil.com',
        '\\\\evil.com',
        `${window.location.protocol === 'https:' ? 'http:' : 'https:'}//${window.location.host}/legit/path`,
      ]
      for (const url of urls) {
        expect(() => reloadNuxtApp({ path: url })).toThrow(expect.objectContaining({ code: 'NUXT_E2010' }))
      }
    }, Array(4).fill('NUXT_E2010'))
  })
  it('reloadNuxtApp should allow same-origin paths', () => {
    expect(() => reloadNuxtApp({ path: '/legit/path' })).not.toThrow()
  })
  it('navigateTo should replace current navigation state if called within middleware', () => {
    const nuxtApp = useNuxtApp()
    nuxtApp._processingMiddleware = true
    expect(navigateTo('/')).toMatchInlineSnapshot(`"/"`)
    expect(navigateTo('/', { replace: true })).toMatchInlineSnapshot(`
      {
        "path": "/",
        "replace": true,
      }
    `)
    nuxtApp._processingMiddleware = false
  })
  it('navigateTo should parse the query the same way the router does when replacing within middleware', () => {
    const nuxtApp = useNuxtApp()
    nuxtApp._processingMiddleware = true
    const location = navigateTo('/?flag&empty=', { replace: true }) as { query: unknown }
    nuxtApp._processingMiddleware = false
    expect(location.query).toEqual(router.resolve('/?flag&empty=').query)
  })
  it('navigateTo should use `parseQuery` from the router options when replacing within middleware', () => {
    routerOptions.parseQuery = search => ({ search })

    onTestFinished(() => { delete routerOptions.parseQuery })
    const nuxtApp = useNuxtApp()
    nuxtApp._processingMiddleware = true
    const location = navigateTo('/?a=1', { replace: true }) as { query: unknown }
    nuxtApp._processingMiddleware = false
    expect(location.query).toEqual({ search: 'a=1' })
  })

  it('#28425', async () => {
    router.addRoute({
      name: 'slug',
      path: '/28425/:slug',
      component: defineComponent({
        template: '<div> slug page </div>',
        async setup () {
          await new Promise(res => setTimeout(res, 200))
        },
      }),
    })
    const el = await mountSuspended({ setup: () => () => h(NuxtPage) })
    const route = useRoute()
    await navigateTo('/28425/p1') // remove this line to prevent the issue.
    await navigateTo('/28425/p1')
    await navigateTo('/28425/p2')
    await navigateTo('/28425/p3')
    await waitForPageChange()
    expect(el.html()).toContain('<div> slug page </div>')
    expect(route.fullPath).toMatchInlineSnapshot(`"/28425/p3"`)
    el.unmount()
    router.removeRoute('slug')
  })

  it('should navigate when called outside middleware while a navigation is pending', async () => {
    const router = useRouter()
    let release!: () => void
    const blocked = new Promise<void>((resolve) => { release = resolve })
    let enter!: () => void
    const entered = new Promise<void>((resolve) => { enter = resolve })
    const removeGuard = router.beforeResolve(async (to) => {
      if (to.query.section === 'roles') {
        enter()
        await blocked
      }
    })

    try {
      const older = navigateTo({ path: '/', query: { section: 'roles' } })
      await entered
      await navigateTo({ path: '/', query: { section: 'employment' } })
      release()
      await older
    } finally {
      removeGuard()
    }

    expect(router.currentRoute.value.query.section).toBe('employment')
  })

  it('should redirect from middleware while an earlier navigation is being cancelled', async () => {
    const router = useRouter()
    let releaseFirst!: () => void
    const firstBlocked = new Promise<void>((resolve) => { releaseFirst = resolve })
    let releaseSecond!: () => void
    const secondBlocked = new Promise<void>((resolve) => { releaseSecond = resolve })
    let enterSecond!: () => void
    const secondEntered = new Promise<void>((resolve) => { enterSecond = resolve })
    const middleware = defineNuxtRouteMiddleware(async (to) => {
      if (to.query.race === 'first') {
        await firstBlocked
      }
      if (to.query.race === 'second') {
        enterSecond()
        await secondBlocked
        return navigateTo({ path: '/', query: { race: 'redirected' } })
      }
    })
    const unregister = addRouteMiddleware(middleware, { global: true })

    try {
      const first = router.push({ path: '/', query: { race: 'first' } })
      const second = router.push({ path: '/', query: { race: 'second' } })
      await secondEntered
      releaseFirst()
      await first
      releaseSecond()
      await second
    } finally {
      unregister()
    }

    expect(router.currentRoute.value.query.race).toBe('redirected')
    expect(router.currentRoute.value.redirectedFrom?.query.race).toBe('second')
  })
})

describe('routing utilities: `addRouteMiddleware`', () => {
  it('returns a function that unregisters global middleware', async () => {
    const router = useRouter()
    const visits: unknown[] = []
    const unregister = addRouteMiddleware((to) => {
      visits.push(to.query.unregister)
    })
    onTestFinished(unregister)
    await router.push({ path: '/', query: { unregister: 'before' } })
    unregister()
    await router.push({ path: '/', query: { unregister: 'after' } })
    expect(router.currentRoute.value.query.unregister).toBe('after')
    expect(visits).toEqual(['before'])
  })

  it('removes a global middleware only once when unregister is called twice', () => {
    const nuxtApp = useNuxtApp()
    const middleware = () => {}
    const unregister = addRouteMiddleware(middleware)
    const unregisterAgain = addRouteMiddleware(middleware)
    onTestFinished(unregisterAgain)
    unregister()
    unregister()
    expect(nuxtApp._middleware.global.filter(mw => mw === middleware)).toHaveLength(1)
  })

  it('preserves registration order when unregistering a duplicate global middleware', () => {
    const nuxtApp = useNuxtApp()
    const existingCount = nuxtApp._middleware.global.length
    const first = () => {}
    const second = () => {}
    const unregisterFirst = addRouteMiddleware(first)
    const unregisterSecond = addRouteMiddleware(second)
    const unregisterDuplicate = addRouteMiddleware(first)
    onTestFinished(() => {
      unregisterFirst()
      unregisterSecond()
      unregisterDuplicate()
    })
    unregisterDuplicate()
    expect(nuxtApp._middleware.global.slice(existingCount)).toEqual([first, second])
  })

  it('returns a function that unregisters named middleware', () => {
    const nuxtApp = useNuxtApp()
    const middleware = () => {}
    const unregister = addRouteMiddleware('test-named', middleware)
    expect(nuxtApp._middleware.named['test-named']).toBe(middleware)
    unregister()
    expect(nuxtApp._middleware.named['test-named']).toBeUndefined()
  })

  it('does not remove named middleware that has since been replaced', () => {
    const nuxtApp = useNuxtApp()
    const first = () => {}
    const second = () => {}
    const unregister = addRouteMiddleware('test-named', first)
    addRouteMiddleware('test-named', second)
    onTestFinished(() => { delete nuxtApp._middleware.named['test-named'] })
    unregister()
    expect(nuxtApp._middleware.named['test-named']).toBe(second)
  })

  it('does not remove a named middleware that was re-registered when unregister is called again', () => {
    const nuxtApp = useNuxtApp()
    const middleware = () => {}
    const unregister = addRouteMiddleware('test-named', middleware)
    unregister()
    addRouteMiddleware('test-named', middleware)
    onTestFinished(() => { delete nuxtApp._middleware.named['test-named'] })
    unregister()
    expect(nuxtApp._middleware.named['test-named']).toBe(middleware)
  })

  it('removes a named middleware whose name collides with an Object prototype property', () => {
    const nuxtApp = useNuxtApp()
    const unregister = addRouteMiddleware('constructor', () => {})
    unregister()
    expect(nuxtApp._middleware.named.constructor).toBeUndefined()
  })
})

describe('routing utilities: `resolveRouteObject`', () => {
  it('resolveRouteObject should correctly resolve a route object', () => {
    expect(resolveRouteObject({ path: '/test' })).toMatchInlineSnapshot(`"/test"`)
    expect(resolveRouteObject({ path: '/test', hash: '#thing', query: { foo: 'bar' } })).toMatchInlineSnapshot(`"/test?foo=bar#thing"`)
  })
  it('resolveRouteObject should serialise the query the same way the router does', () => {
    const query = { path: 'a/b', empty: '', flag: null, list: ['1', '2'] }
    expect(resolveRouteObject({ path: '/test', query })).toBe(useRouter().resolve({ path: '/test', query }).fullPath)
    expect(resolveRouteObject({ path: 'https://example.com/test?flag&empty=&foo=old', query: { foo: 'new' } })).toBe('https://example.com/test?flag&empty=&foo=new')
    expect(resolveRouteObject({ path: '/test', query: { '?a': '1' } })).toBe(useRouter().resolve({ path: '/test', query: { '?a': '1' } }).fullPath)
  })
  it('resolveRouteObject should use `stringifyQuery` from the router options', () => {
    routerOptions.stringifyQuery = query => Object.keys(query).join(',')
    onTestFinished(() => { delete routerOptions.stringifyQuery })
    expect(resolveRouteObject({ path: 'https://example.com/test', query: { a: '1', b: '2' } })).toBe('https://example.com/test?a,b')
  })
  it('resolveRouteObject should only call `parseQuery` from the router options when the path has a query', () => {
    const parseQuery = vi.fn(() => ({}))

    routerOptions.parseQuery = parseQuery

    onTestFinished(() => { delete routerOptions.parseQuery })
    expect(resolveRouteObject({ path: '/test', query: { a: '1' } })).toBe('/test?a=1')
    expect(parseQuery).not.toHaveBeenCalled()
  })
})

describe('routing utilities: `encodeURL`', () => {
  const encode = (url: string) => {
    const isExternal = hasProtocol(url, { acceptRelative: true })
    return encodeURL(url, isExternal)
  }
  it('encodeURL should correctly encode a URL', () => {
    expect(encode('https://test.com')).toMatchInlineSnapshot(`"https://test.com/"`)
    expect(encode('//test.com')).toMatchInlineSnapshot(`"//test.com/"`)
    expect(encode('mailto:daniel@cœur.com')).toMatchInlineSnapshot(`"mailto:daniel@c%C5%93ur.com"`)
    const encoded = encode('/cœur?redirected=' + encodeURIComponent('https://google.com'))
    expect(new URL('/cœur', 'http://localhost').pathname).toMatchInlineSnapshot(`"/c%C5%93ur"`)
    expect(encoded).toMatchInlineSnapshot(`"/c%C5%93ur?redirected=https%3A%2F%2Fgoogle.com"`)
    expect(useRouter().resolve(encoded).query.redirected).toMatchInlineSnapshot(`"https://google.com"`)
  })

  it.each([
    '/..//evil.com',
    '/.//evil.com',
    '/%2e%2e//evil.com',
    '/app/..//evil.com',
    '/..//evil.com/path?q=1#h',
  ])('does not produce a protocol-relative URL for path-normalization bypass %s', (input) => {
    const result = encode(input)
    expect(result.startsWith('//')).toBe(false)
    expect(new URL(result, 'http://app.test').origin).toBe('http://app.test')
  })
})

describe('routing utilities: `encodeRoutePath`', () => {
  it('should encode decoded unicode paths', () => {
    expect(encodeRoutePath('/café')).toBe(`/${encodeURIComponent('café')}`)
    expect(encodeRoutePath('/测试')).toBe(`/${encodeURIComponent('测试')}`)
    expect(encodeRoutePath('/товары')).toBe(`/${encodeURIComponent('товары')}`)
  })

  it('should not double-encode already-encoded paths', () => {
    const encoded = `/${encodeURIComponent('café')}`
    expect(encodeRoutePath(encoded)).toBe(encoded)
    expect(encodeRoutePath('/%E6%B5%8B%E8%AF%95')).toBe('/%E6%B5%8B%E8%AF%95')
  })

  it('should preserve query and hash', () => {
    expect(encodeRoutePath('/café?q=foo')).toBe(`/${encodeURIComponent('café')}?q=foo`)
    expect(encodeRoutePath('/café?q=foo#bar')).toBe(`/${encodeURIComponent('café')}?q=foo#bar`)
  })

  it('should leave sub-delimiters literal, as vue-router does', () => {
    expect(encodeRoutePath('/a&b')).toBe('/a&b')
    expect(encodeRoutePath('/a+b')).toBe('/a+b')
    expect(encodeRoutePath('/a[b]')).toBe('/a[b]')
    expect(encodeRoutePath('/normal')).toBe('/normal')
  })

  it('should preserve encoded slashes', () => {
    expect(encodeRoutePath('/a%2Fb')).toBe('/a%2Fb')
  })
})

describe('routing utilities: `navigateTo` path encoding', () => {
  it('should encode decoded unicode paths for vue-router', async () => {
    const router = useRouter()
    const push = vi.spyOn(router, 'push')
    await navigateTo('/café')
    expect(push).toHaveBeenCalledWith(`/${encodeURIComponent('café')}`)
    push.mockRestore()
  })

  it('should not double-encode already-encoded paths', async () => {
    const router = useRouter()
    const push = vi.spyOn(router, 'push')
    const encoded = `/${encodeURIComponent('café')}`
    await navigateTo(encoded)
    expect(push).toHaveBeenCalledWith(encoded)
    push.mockRestore()
  })

  it('should not encode object locations', async () => {
    const router = useRouter()
    const push = vi.spyOn(router, 'push')
    const to = { path: '/test', query: { foo: 'bar' } }
    await navigateTo(to)
    expect(push).toHaveBeenCalledWith(to)
    push.mockRestore()
  })
})

describe('routing utilities: `useRoute`', () => {
  let nuxtApp: ReturnType<typeof useNuxtApp>
  let router: ReturnType<typeof useRouter>
  let logs: ConsoleCapture

  beforeEach(() => {
    logs = captureConsole()
    nuxtApp = useNuxtApp()
    router = useRouter()
  })

  function waitForPageChange () {
    return new Promise<void>(resolve => nuxtApp.hooks.hookOnce('page:finish', () => resolve()))
  }

  afterEach(() => {
    router.clearRoutes()
    logs.restore()
    logs.expectOnly([/^\[VUE_ROUTER_R0004\]/])
  })

  it('should provide a route', async () => {
    await navigateTo('/')
    expect(useRoute()).toMatchObject({
      fullPath: '/',
      hash: '',
      matched: expect.arrayContaining([]),
      meta: {},
      name: 'catchall',
      params: {},
      path: '/',
      query: {},
      redirectedFrom: undefined,
    })
  })

  it('should sync route after child suspense resolves', async () => {
    router.addRoute({
      name: 'parent-test',
      path: '/parent',
      component: defineComponent({
        setup: () => () => h('div', ['parent', h(NuxtPage)]),
      }),
      children: [
        {
          name: 'parent',
          path: '',
          component: defineComponent({
            template: '<div> parent/index </div>',
          }),
        },
        {
          name: 'parent-suspense',
          path: 'suspense',
          component: defineComponent({
            template: '<div> parent/suspense </div>',
            setup: () => new Promise(resolve => setTimeout(resolve, 1)),
          }),
        },
      ],
    })

    const el = await mountSuspended({ setup: () => () => h(NuxtPage) })
    const route = useRoute()

    await navigateTo('/parent')
    await waitForPageChange()

    expect(el.html()).toContain('<div> parent/index </div>')
    expect(route.name).toBe('parent')

    await navigateTo('/parent/suspense')

    expect(el.html()).toContain('<div> parent/index </div>')
    expect(route.name).toBe('parent')

    await waitForPageChange()

    expect(el.html()).toContain('<div> parent/suspense </div>')
    expect(route.name).toBe('parent-suspense')

    el.unmount()
    router.removeRoute('parent-test')
  })

  it('should update a route created in a detached scope across navigation', async () => {
    // minimal `createSharedComposable` from the reproduction in #18903
    let sharedRoute: ReturnType<typeof useRoute> | undefined
    const useSharedRoute = () => (sharedRoute ||= effectScope(true).run(() => useRoute())!)

    let injectedRoute: ReturnType<typeof useRoute>
    let childScopeRoute: ReturnType<typeof useRoute>

    router.addRoute({
      name: 'shared-a',
      path: '/shared-a',
      component: defineComponent({
        template: '<div />',
        setup: () => {
          injectedRoute = useRoute()
          childScopeRoute = effectScope().run(() => useRoute())!
          useSharedRoute()
        },
      }),
    })
    router.addRoute({
      name: 'shared-b',
      path: '/shared-b',
      component: defineComponent({ template: '<div />' }),
    })

    const el = await mountSuspended({ setup: () => () => h(NuxtPage) })

    await navigateTo('/shared-a')
    await waitForPageChange()
    expect(sharedRoute!.name).toBe('shared-a')

    await navigateTo('/shared-b?q=test')
    await waitForPageChange()
    // the detached scope outlives the page, so it follows the current route
    expect(sharedRoute!.name).toBe('shared-b')
    expect(sharedRoute!.query).toMatchObject({ q: 'test' })
    // routes obtained within the page's own scope stay frozen at that page's route
    expect(injectedRoute!.name).toBe('shared-a')
    expect(childScopeRoute!.name).toBe('shared-a')

    el.unmount()
    router.removeRoute('shared-a')
    router.removeRoute('shared-b')
  })
})

describe('routing utilities: in-component route guards', () => {
  it('delegates onBeforeRouteLeave and onBeforeRouteUpdate to vue-router (#37715)', async () => {
    const router = useRouter()
    const calls: string[] = []
    let blockLeave = false

    router.addRoute({
      name: 'guard-users-id',
      path: '/guard-users/:id',
      component: defineComponent({
        setup () {
          onBeforeRouteLeave(() => {
            calls.push('leave')
            return !blockLeave
          })
          onBeforeRouteUpdate(() => { calls.push('update') })
          return () => h('div', 'user page')
        },
      }),
    })
    router.addRoute({
      name: 'guard-about',
      path: '/guard-about',
      component: defineComponent({ setup: () => () => h('div', 'about page') }),
    })

    const el = await mountSuspended({ setup: () => () => h(NuxtPage) }, { route: '/guard-users/1?tab=overview' })
    const removeBeforeEach = router.beforeEach(() => { calls.push('beforeEach') })
    onTestFinished(() => {
      removeBeforeEach()
      el.unmount()
      router.removeRoute('guard-users-id')
      router.removeRoute('guard-about')
    })

    calls.length = 0

    await router.push('/guard-users/1?tab=details')
    await flushPromises()
    expect(calls).toEqual(['beforeEach', 'update'])

    calls.length = 0
    await router.push('/guard-users/2?tab=details')
    await flushPromises()
    expect(calls).toEqual(['beforeEach', 'update'])

    calls.length = 0
    blockLeave = true
    await router.push('/guard-about')
    await flushPromises()
    expect(calls).toEqual(['leave'])
    expect(router.currentRoute.value.path).toBe('/guard-users/2')

    calls.length = 0
    blockLeave = false
    await router.push('/guard-about')
    await flushPromises()
    expect(calls).toEqual(['leave', 'beforeEach'])
    expect(router.currentRoute.value.path).toBe('/guard-about')

    calls.length = 0
    await router.push('/guard-about?tab=2')
    await flushPromises()
    expect(calls).toEqual(['beforeEach'])
  })
})

describe('routing utilities: `abortNavigation`', () => {
  let logs: ConsoleCapture
  beforeEach(() => {
    logs = captureConsole()
  })
  afterEach(() => {
    logs.restore()
    logs.expectOnly([/^\[VUE_ROUTER_R0004\]/])
  })

  it('should throw an error if one is provided', () => {
    const error = useError()
    expect(() => abortNavigation({ message: 'Page not found' })).toThrowErrorMatchingInlineSnapshot('[HTTPError: Page not found]')
    expect(error.value).toBe(undefined)
  })
  it('should block navigation if no error is provided', () => {
    expect(abortNavigation()).toMatchInlineSnapshot('false')
  })
  it('should abort navigation from a router guard in development', async () => {
    vi.stubGlobal('__TEST_DEV__', true)
    const router = useRouter()
    const removeGuard = router.beforeEach(to => to.query.abortGuard ? abortNavigation() : undefined)
    try {
      const failure = await router.push('/?abortGuard=1')
      expect(isNavigationFailure(failure, NavigationFailureType.aborted)).toBe(true)
    } finally {
      removeGuard()
      vi.unstubAllGlobals()
    }
  })

  describe('aborted navigation', () => {
    const abortMiddleware = defineNuxtRouteMiddleware(to => to.query.abort ? abortNavigation() : undefined)
    let restoreRoutes = () => {}
    let unregisterAbort = () => {}

    beforeEach(() => {
      const router = useRouter()
      const catchall = router.getRoutes().find(route => route.name === 'catchall')
      if (catchall) {
        router.removeRoute('catchall')
      }
      router.addRoute({ name: 'abort-matched', path: '/abort-matched', component: defineComponent({ template: '<div />' }) })
      restoreRoutes = () => {
        router.removeRoute('abort-matched')
        if (catchall) {
          router.addRoute(catchall)
        }
      }
      unregisterAbort = addRouteMiddleware(abortMiddleware, { global: true })
    })

    afterEach(async () => {
      unregisterAbort()
      await clearError()
      await navigateTo('/abort-matched')
      restoreRoutes()
    })

    it('should not show a 404 for an unmatched route', async () => {
      const error = useError()
      await navigateTo('/abort-unmatched?abort=1')
      expect(error.value).toBeUndefined()
    })

    it.each(['/abort-matched?abort=1', '/abort-unmatched-2?abort=1'])('should keep the current error when navigating to %s', async (target) => {
      const error = useError()
      await navigateTo('/abort-unmatched')
      expect(error.value?.message).toBe('Page not found: /abort-unmatched')

      await navigateTo(target)
      expect(error.value?.message).toBe('Page not found: /abort-unmatched')
    })
  })
})

describe('routing utilities: `setPageLayout`', () => {
  let logs: ConsoleCapture
  beforeEach(() => {
    logs = captureConsole()
  })
  afterEach(() => {
    logs.restore()
    logs.expectOnly([/^\[VUE_ROUTER_R0004\]/])
  })

  it('should set layout on page metadata if run outside middleware', () => {
    const route = useRoute()
    expect(route.meta.layout).toBeUndefined()
    setPageLayout('custom')
    expect(route.meta.layout).toEqual('custom')
    route.meta.layout = undefined
  })

  it('should not set layout directly if run within middleware', () => {
    const route = useRoute()
    const nuxtApp = useNuxtApp()
    nuxtApp._processingMiddleware = true
    setPageLayout('custom')
    expect(route.meta.layout).toBeUndefined()
    nuxtApp._processingMiddleware = false
  })

  it('should set layout on the target route if run within a router guard', async () => {
    const router = useRouter()
    router.addRoute({
      name: 'layout-guard-test',
      path: '/layout-guard-test',
      component: defineComponent({ template: '<div />' }),
    })
    const from = router.currentRoute.value
    const removeGuard = router.beforeEach((to) => {
      if (to.path === '/layout-guard-test') {
        setPageLayout('custom')
      }
    })
    try {
      await router.push('/layout-guard-test')
    } finally {
      removeGuard()
      router.removeRoute('layout-guard-test')
    }
    expect(from.meta.layout).toBeUndefined()
    expect(router.currentRoute.value.meta.layout).toBe('custom')
  })

  it.each([
    ['to the current route', ['/?layoutRedirect=current']],
    ['through another route to the current route', ['/?layoutRedirect=hop', '/?layoutRedirect=current']],
  ])('should set layout on page metadata after middleware redirects %s', async (_, targets) => {
    const router = useRouter()
    const route = useRoute()
    await router.push('/')
    const middleware = defineNuxtRouteMiddleware((to) => {
      if (to.query.layoutRedirect === 'hop') {
        return navigateTo('/?layoutRedirect=current')
      }
      if (to.query.layoutRedirect === 'current') {
        return navigateTo('/')
      }
    })
    const unregister = addRouteMiddleware(middleware, { global: true })
    try {
      await router.push(targets[0]!)
    } finally {
      unregister()
    }
    expect(route.fullPath).toBe('/')
    setPageLayout('custom')
    expect(route.meta.layout).toBe('custom')
    route.meta.layout = undefined
  })

  it('should preserve layout and props on same-path (query-only) navigation', async () => {
    const router = useRouter()
    router.addRoute({
      name: 'layout-props-test',
      path: '/layout-props-test',
      component: defineComponent({ template: '<div />' }),
    })
    await router.push('/layout-props-test')
    const route = useRoute()
    setPageLayout('with-props', { someProp: 'hello' })
    expect(route.meta.layout).toEqual('with-props')
    expect(route.meta.layoutProps).toEqual({ someProp: 'hello' })
    await router.push({ query: { tab: 'b' } })
    expect(route.meta.layout).toEqual('with-props')
    expect(route.meta.layoutProps).toEqual({ someProp: 'hello' })
    router.removeRoute('layout-props-test')
  })
})

describe('callOnce', () => {
  let logs: ConsoleCapture
  beforeEach(() => {
    logs = captureConsole()
  })
  afterEach(() => {
    logs.restore()
    logs.expectOnly([/^\[VUE_ROUTER_R0004\]/])
  })

  describe.each([
    ['without options', undefined],
    ['with "render" option', { mode: 'render' as const }],
    ['with "navigation" option', { mode: 'navigation' as const }],
  ])('%s', (_name, options) => {
    let nuxtApp: ReturnType<typeof useNuxtApp>
    beforeEach(() => {
      nuxtApp = useNuxtApp()
    })
    afterEach(() => {
      nuxtApp.payload.once.clear()
    })
    it('should only call composable once', async () => {
      const fn = vi.fn()
      const execute = () => options ? callOnce(fn, options) : callOnce(fn)
      await execute()
      await execute()
      expect(fn).toHaveBeenCalledTimes(1)
    })

    it('should only call composable once when called in parallel', async () => {
      const fn = vi.fn().mockImplementation(() => new Promise(resolve => setTimeout(resolve, 1)))
      const execute = () => options ? callOnce(fn, options) : callOnce(fn)
      await Promise.all([execute(), execute(), execute()])
      expect(fn).toHaveBeenCalledTimes(1)

      const fnSync = vi.fn().mockImplementation(() => {})
      const executeSync = () => options ? callOnce(fnSync, options) : callOnce(fnSync)
      await Promise.all([executeSync(), executeSync(), executeSync()])
      expect(fnSync).toHaveBeenCalledTimes(1)
    })

    it('should wait for the callback when called again from inside it', async () => {
      let finish!: () => void
      const pending = new Promise<void>((resolve) => { finish = resolve })
      const settled = vi.fn()
      let nested: Promise<void> | undefined
      const outer = callOnce('nested-key', () => {
        nested = callOnce('nested-key', () => pending, options).then(settled)
        return pending
      }, options)

      await new Promise(resolve => setTimeout(resolve))
      expect(settled).not.toHaveBeenCalled()

      finish()
      await Promise.all([outer, nested])
      expect(settled).toHaveBeenCalledOnce()
    })

    it('should use key to dedupe', async () => {
      const fn = vi.fn()
      const execute = (key?: string) => options ? callOnce(key, fn, options) : callOnce(key, fn)
      await execute('first')
      await execute('first')
      await execute('second')
      expect(fn).toHaveBeenCalledTimes(2)
    })

    it.runIf(options?.mode === 'navigation')('should rerun on navigation', async () => {
      const fn = vi.fn()
      const execute = () => options ? callOnce(fn, options) : callOnce(fn)
      await execute()
      await execute()
      expect(fn).toHaveBeenCalledTimes(1)

      await navigateTo('/test')
      await execute()
      expect(fn).toHaveBeenCalledTimes(2)
    })

    // https://github.com/nuxt/nuxt/issues/31483
    it.runIf(options?.mode === 'navigation')('should keep the key when called from route middleware and across redirects', async () => {
      const fn = vi.fn()
      const removeMiddleware = addRouteMiddleware(async (to) => {
        if (!to.path.startsWith('/call-once-mw')) {
          return
        }
        await callOnce('call-once-mw-key', fn, { mode: 'navigation' })
        if (to.path === '/call-once-mw-redir') {
          return navigateTo('/call-once-mw-dest')
        }
      })
      onTestFinished(removeMiddleware)

      await navigateTo('/call-once-mw-1')
      await callOnce('call-once-mw-key', fn, options)
      expect(fn).toHaveBeenCalledTimes(1)

      await navigateTo('/call-once-mw-redir')
      expect(useRouter().currentRoute.value.fullPath).toBe('/call-once-mw-dest')
      await callOnce('call-once-mw-key', fn, options)
      expect(fn).toHaveBeenCalledTimes(2)
    })

    it.runIf(options?.mode === 'navigation')('should not rerun after middleware refuses a navigation', async () => {
      const fn = vi.fn()
      const execute = () => callOnce('call-once-refused', fn, { mode: 'navigation' })
      onTestFinished(addRouteMiddleware(to => to.path !== '/call-once-refused-refused'))

      await navigateTo('/call-once-refused')
      await execute()
      await navigateTo('/call-once-refused-refused')
      await execute()
      expect(fn).toHaveBeenCalledTimes(1)

      await navigateTo('/call-once-refused-next')
      await execute()
      expect(fn).toHaveBeenCalledTimes(2)
    })

    it.runIf(options?.mode === 'navigation')('should run again on a page after middleware of a superseded navigation ran it', async () => {
      const router = useRouter()
      const fn = vi.fn()
      const release: Record<string, () => void> = {}
      const removeMiddleware = addRouteMiddleware(async (to) => {
        if (!to.path.startsWith('/call-once-superseded-')) { return }
        await new Promise<void>((resolve) => { release[to.path] = resolve })
        if (to.path === '/call-once-superseded-old') {
          await callOnce('call-once-superseded', fn, { mode: 'navigation' })
        }
      })
      onTestFinished(removeMiddleware)

      const older = router.push('/call-once-superseded-old')
      await vi.waitFor(() => expect(release).toHaveProperty('/call-once-superseded-old'))
      const newer = router.push('/call-once-superseded-new')
      await vi.waitFor(() => expect(release).toHaveProperty('/call-once-superseded-new'))

      release['/call-once-superseded-old']!()
      await vi.waitFor(() => expect(fn).toHaveBeenCalledTimes(1))
      release['/call-once-superseded-new']!()
      await Promise.all([older, newer])

      await callOnce('call-once-superseded', fn, { mode: 'navigation' })
      expect(fn).toHaveBeenCalledTimes(2)
    })

    it.runIf(options?.mode === 'navigation')('should rerun on every consecutive navigation', async () => {
      const fn = vi.fn().mockImplementation(() => new Promise(resolve => setTimeout(resolve, 1)))
      const execute = () => options ? callOnce('consecutive-nav', fn, options) : callOnce('consecutive-nav', fn)

      // First execution with page:start firing during async fn (simulates Suspense.onPending)
      const p1 = execute()
      await nuxtApp.callHook('page:start')
      await p1
      expect(fn).toHaveBeenCalledTimes(1)

      // First navigation
      await navigateTo('/page-2')
      const p2 = execute()
      await nuxtApp.callHook('page:start')
      await p2
      expect(fn).toHaveBeenCalledTimes(2)

      // Second navigation - should NOT be skipped
      await navigateTo('/page-3')
      const p3 = execute()
      await nuxtApp.callHook('page:start')
      await p3
      expect(fn).toHaveBeenCalledTimes(3)
    })

    // https://github.com/nuxt/nuxt/issues/37146
    it.runIf(options?.mode === 'navigation')('should rerun on the next navigation after navigating away while it was still running', async () => {
      let finish!: () => void
      const fn = vi.fn()
        .mockImplementationOnce(() => new Promise<void>((resolve) => { finish = resolve }))
        .mockImplementation(() => {})
      const execute = () => callOnce('superseded-nav', fn, options)

      await navigateTo('/superseded-1')
      const pending = execute()

      // navigate away while the callback is still running
      await navigateTo('/superseded-2')
      finish()
      await pending
      expect(fn).toHaveBeenCalledTimes(1)

      // the next navigation must run the callback again
      await navigateTo('/superseded-3')
      await execute()
      expect(fn).toHaveBeenCalledTimes(2)
    })

    it.runIf(options?.mode === 'navigation').each(['resolves', 'rejects'] as const)('should not reuse a callback still running from the previous route when it %s', async (outcome) => {
      const settlers: Array<{ resolve: () => void, reject: (e: Error) => void }> = []
      const fn = vi.fn().mockImplementation(() => new Promise<void>((resolve, reject) => { settlers.push({ resolve, reject }) }))
      const key = `superseded-reuse-${outcome}`
      const execute = () => callOnce(key, fn, options)

      await navigateTo(`/${key}-1`)
      const first = execute()

      await navigateTo(`/${key}-2`)
      const second = execute()
      expect(fn).toHaveBeenCalledTimes(2)

      // settling the first call must not drop the second, still running one
      if (outcome === 'resolves') {
        settlers[0]!.resolve()
        await first
      } else {
        settlers[0]!.reject(new Error('first'))
        await expect(first).rejects.toThrow('first')
      }
      const third = execute()
      expect(fn).toHaveBeenCalledTimes(2)

      settlers[1]!.resolve()
      await Promise.all([second, third])
      await execute()
      expect(fn).toHaveBeenCalledTimes(2)
    })

    it.runIf(options?.mode === 'navigation')('should tell runs apart when the callback returns a shared promise', async () => {
      let finish!: () => void
      const shared = new Promise<void>((resolve) => { finish = resolve })
      const fn = vi.fn(() => shared)
      const execute = () => callOnce('superseded-shared', fn, options)

      await navigateTo('/superseded-shared-1')
      const first = execute()
      let rerun: Promise<void> | undefined
      void shared.then(() => { rerun = execute() })

      await navigateTo('/superseded-shared-2')
      const second = execute()
      expect(fn).toHaveBeenCalledTimes(2)

      finish()
      await Promise.all([first, second])
      await rerun
      expect(fn).toHaveBeenCalledTimes(2)
    })

    it('should retry after a rejected promise', async () => {
      const fn = vi.fn()
        .mockRejectedValueOnce(new Error('fail'))
        .mockResolvedValueOnce(undefined)
      const execute = () => options ? callOnce('retry-key', fn, options) : callOnce('retry-key', fn)
      await expect(execute()).rejects.toThrow('fail')
      expect(fn).toHaveBeenCalledTimes(1)

      await execute()
      expect(fn).toHaveBeenCalledTimes(2)
    })
  })
})

describe.each([
  { name: 'useRouteAnnouncer', useAnnouncer: useRouteAnnouncer, resetsOnDispose: false },
  { name: 'useAnnouncer', useAnnouncer, resetsOnDispose: true },
])('$name', ({ useAnnouncer, resetsOnDispose }) => {
  it('should default to polite politeness', () => {
    expect(useAnnouncer().politeness.value).toBe('polite')
  })

  it('should accept a politeness', () => {
    expect(useAnnouncer({ politeness: 'assertive' }).politeness.value).toBe('assertive')
  })

  it('should set message and politeness', () => {
    const announcer = useAnnouncer()
    announcer.set('Test message with politeness', 'assertive')
    expect(announcer.message.value).toBe('Test message with politeness')
    expect(announcer.politeness.value).toBe('assertive')

    announcer.polite('Test message polite')
    expect(announcer.message.value).toBe('Test message polite')
    expect(announcer.politeness.value).toBe('polite')

    announcer.assertive('Test message assertive')
    expect(announcer.message.value).toBe('Test message assertive')
    expect(announcer.politeness.value).toBe('assertive')
  })

  it('should share the announcer until the last scope using it is disposed', () => {
    const scope1 = effectScope()
    const scope2 = effectScope()
    const announcer = scope1.run(() => useAnnouncer())!
    expect(scope2.run(() => useAnnouncer())).toBe(announcer)
    announcer.assertive('Still in use')

    scope1.stop()
    expect(useAnnouncer()).toBe(announcer)
    expect(announcer.message.value).toBe('Still in use')

    scope2.stop()
    expect(announcer.message.value).toBe(resetsOnDispose ? '' : 'Still in use')
    expect(useAnnouncer()).not.toBe(announcer)
  })
})

describe('namespace access to useNuxtApp', () => {
  it('should return the nuxt instance when used with correct appId', () => {
    const nuxtApp = useNuxtApp()
    expect(useNuxtApp(nuxtApp._id)).toBe(nuxtApp)
  })

  it('should throw an error when used with wrong appId', () => {
    withDiagnostics(() => {
      expect(() => useNuxtApp('nuxt-app-unknown')).toThrow()
    }, 'NUXT_E1001')
  })
})

describe('injectHead', () => {
  it('creates and provides the client head on first use', () => {
    const vueApp = createApp({ render: () => null })
    const nuxtApp = { vueApp, runWithContext: (fn: () => unknown) => vueApp.runWithContext(fn) } as unknown as NuxtApp

    expect(vueApp.runWithContext(() => inject(headSymbol, null))).toBeNull()
    const head = injectHead(nuxtApp)
    expect(injectHead(nuxtApp)).toBe(head)
    expect(vueApp.runWithContext(() => inject(headSymbol))).toBe(head)
  })
})
