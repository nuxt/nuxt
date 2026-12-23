import { afterEach, beforeEach, describe, expect, it, onTestFinished, vi } from 'vitest'
import { computed, effectScope, nextTick, onScopeDispose, reactive, ref, watch, watchEffect } from 'vue'
import { navigateTo, useCookie, useNuxtApp } from '#app'

describe('navigateTo external', () => {
  const locationStub = { href: '', pathname: '/', protocol: 'http:', replace: vi.fn() }

  beforeEach(() => {
    locationStub.href = ''
    locationStub.replace.mockReset()
    vi.spyOn(window, 'location', 'get').mockReturnValue(locationStub as unknown as Location)
  })

  afterEach(() => {
    vi.restoreAllMocks()
  })

  function mockBeforeUnload (handler: () => void) {
    window.addEventListener('beforeunload', handler)
    onTestFinished(() => window.removeEventListener('beforeunload', handler))
    return () => window.dispatchEvent(new Event('beforeunload'))
  }

  it('writes cookie values before navigating', async () => {
    const nuxtApp = useNuxtApp()
    const cookie = await nuxtApp.runWithContext(() => useCookie('navigate-external', { watch: false }))
    cookie.value = 'pending'
    expect(document.cookie).not.toContain('navigate-external=pending')

    let cookiesAtNavigation = ''
    vi.spyOn(locationStub, 'href', 'set').mockImplementation(() => {
      cookiesAtNavigation = document.cookie
    })
    const navigation = navigateTo('https://example.com', { external: true })

    expect(cookiesAtNavigation).toContain('navigate-external=pending')
    await navigation
  })

  it('tracks changes to the replace option', async () => {
    const options = reactive({ external: true, replace: false })
    const stop = watchEffect(() => {
      navigateTo('https://example.com', options)
    })
    onTestFinished(stop)

    expect(locationStub.href).toBe('https://example.com')
    expect(locationStub.replace).not.toHaveBeenCalled()

    options.replace = true
    await nextTick()
    expect(locationStub.replace).toHaveBeenCalledExactlyOnceWith('https://example.com')
  })

  it.each(['href', 'replace'])('does not track an expiring cookie or state read during beforeunload via location.%s', async (method) => {
    const name = `navigate-external-${method}`
    const scope = effectScope()
    onTestFinished(() => scope.stop())
    const cookie = scope.run(() => useCookie(name, { maxAge: 60, default: () => 0 }))!
    const increment = ref(1)
    const dispose = vi.fn()
    const unload = mockBeforeUnload(() => {
      onScopeDispose(dispose)
      cookie.value += increment.value
    })

    // Only dispatch once so a regression cannot cause an endless navigation loop.
    if (method === 'replace') {
      locationStub.replace.mockImplementationOnce(unload)
    } else {
      vi.spyOn(locationStub, 'href', 'set').mockImplementationOnce(unload)
    }

    const redirect = vi.fn(() => {
      navigateTo('https://example.com', method === 'replace' ? { external: true, replace: true } : { external: true })
    })
    const stop = scope.run(() => watchEffect(redirect))!
    onTestFinished(stop)

    await nextTick()
    expect(document.cookie).toContain(`${name}=1`)
    expect(redirect).toHaveBeenCalledOnce()

    increment.value++
    await nextTick()
    expect(redirect).toHaveBeenCalledOnce()
    expect(dispose).not.toHaveBeenCalled()
    scope.stop()
    expect(dispose).toHaveBeenCalledOnce()
  })

  it('tracks the open target without tracking beforeunload reads when opening _self', async () => {
    const options = reactive({ external: true, open: { target: '_self' } })
    const cookie = useCookie('navigate-open', { default: () => 0 })
    const increment = ref(1)
    const unload = mockBeforeUnload(() => { cookie.value += increment.value })
    const open = vi.spyOn(window, 'open').mockReturnValue(null).mockImplementationOnce(() => {
      unload()
      return null
    })
    const stop = watchEffect(() => {
      navigateTo('https://example.com', options)
    })
    onTestFinished(stop)

    expect(cookie.value).toBe(1)
    expect(open).toHaveBeenCalledExactlyOnceWith('https://example.com', '_self', 'noopener=true')
    cookie.value++
    increment.value++
    await nextTick()
    expect(open).toHaveBeenCalledOnce()

    options.open.target = '_blank'
    await nextTick()
    expect(open).toHaveBeenCalledTimes(2)
    expect(open).toHaveBeenLastCalledWith('https://example.com', '_blank', 'noopener=true')
  })

  it.each([true, false])('tracks dependencies around navigation but not cookies with watch: %s', async (watchCookie) => {
    const cookie = useCookie(`navigate-plain-${watchCookie}`, { watch: watchCookie })
    const shouldRedirect = ref(true)
    const after = ref(0)
    const seen = vi.fn()
    const stop = watchEffect(() => {
      if (shouldRedirect.value) {
        navigateTo('https://example.com', { external: true })
      }
      seen(after.value)
    })
    onTestFinished(stop)

    cookie.value = 'changed'
    await nextTick()
    expect(seen).toHaveBeenCalledOnce()

    after.value++
    await nextTick()
    expect(seen).toHaveBeenLastCalledWith(1)

    shouldRedirect.value = false
    await nextTick()
    expect(seen).toHaveBeenCalledTimes(3)
  })

  it('does not invalidate a computed getter when a nested cookie value changes', async () => {
    const cookie = useCookie('navigate-nested', { watch: false, default: () => ({ nested: { count: 0 } }) })
    cookie.value.nested.count++
    const navigate = vi.spyOn(locationStub, 'href', 'set')
    const redirect = computed(() => navigateTo('https://example.com', { external: true }))

    await redirect.value
    cookie.value.nested.count++
    await redirect.value

    expect(navigate).toHaveBeenCalledOnce()
  })

  it.each(['a cookie writer', 'location.href'])('restores tracking when %s throws', async (source) => {
    const during = ref(0)
    const after = ref(0)
    const fail = () => { throw new Error(`${source} ${during.value}`) }
    if (source === 'a cookie writer') {
      const writers = useNuxtApp()._cookieWriters ||= new Set()
      writers.add(fail)
      onTestFinished(() => { writers.delete(fail) })
    } else {
      vi.spyOn(locationStub, 'href', 'set').mockImplementation(fail)
    }

    const getter = vi.fn(() => {
      expect(() => navigateTo('https://example.com', { external: true })).toThrow(source)
      return after.value
    })
    const stop = watch(getter, vi.fn())
    onTestFinished(stop)

    during.value++
    await nextTick()
    expect(getter).toHaveBeenCalledOnce()

    after.value++
    await nextTick()
    expect(getter).toHaveBeenCalledTimes(2)
  })

  it('keeps the app scope active when the page enters the back/forward cache', async () => {
    const nuxtApp = useNuxtApp()

    await navigateTo('https://example.com', { external: true })
    window.dispatchEvent(Object.assign(new Event('pagehide'), { persisted: true }))

    expect(nuxtApp._scope.active).toBe(true)
  })

  it('defers scope cleanup until the page unloads', async () => {
    const nuxtApp = useNuxtApp()

    await navigateTo('https://example.com', { external: true })

    expect(locationStub.href).toBe('https://example.com')
    expect(nuxtApp._scope.active).toBe(true)

    window.dispatchEvent(new Event('pagehide'))

    expect(nuxtApp._scope.active).toBe(false)
  })
})
