import { defineComponent, getCurrentInstance, onErrorCaptured, useId } from 'vue'
import type { ComponentPublicInstance, DefineSetupFnComponent, SlotsType, VNode } from 'vue'
import { ssrRenderSlot } from 'vue/server-renderer'

import { useNuxtApp } from '../nuxt'
import type { NuxtApp } from '../nuxt'
import { clearNuxtState, useState } from '../composables/state'
import { _invokeAppErrorHandler, createError, isUntrustedError } from '../composables/error'
import type { NuxtError } from '../composables/error'
import { stringifyPayload } from '../internal/stringify-payload'
import { createIdScope, isVaporSlot, resetIdScope } from './utils'
import { captureTeleports, createBuffer, settleBuffer } from './ssr-buffer'
import type { SSRBuffer, SSRBufferItem } from './ssr-buffer'
import { renderDiagnostics } from '../diagnostics/render'
import { ssrErrorBoundary, vapor } from '#build/nuxt.config.mjs'

interface NuxtErrorBoundaryProps {
  /**
   * When the error was caught during server-side rendering, re-render the default slot on the
   * client once mounted (falling back to the `#error` slot again if it throws there too).
   */
  retryOnClient?: boolean
}

type BoundaryError = Error & Partial<Pick<NuxtError, 'status' | 'statusText' | 'data' | 'cause' | 'fatal'>>

type NuxtErrorBoundaryEmits = {
  error: (error: BoundaryError) => void
}

type NuxtErrorBoundarySlots = SlotsType<{
  default?: () => VNode[]
  error?: (props: {
    /** The error that was caught. Errors created with `createError` also carry `status`, `statusText`, `data`, `cause` and `fatal`. */
    error: BoundaryError
    /** Clears the boundary's error and re-renders the default slot. */
    clearBoundaryError: () => void
    /** @deprecated Use `clearBoundaryError` instead. */
    clearError: () => void
  }) => VNode[]
}>

type Push = (item: SSRBufferItem) => void

const noop = () => {}

function canSerialise (getValue: () => unknown, nuxtApp: NuxtApp): boolean {
  try {
    stringifyPayload(getValue(), nuxtApp.ssrContext?.['~payloadReducers'])
    return true
  } catch {
    return false
  }
}

function toPublicError (err: unknown, nuxtApp: NuxtApp): NuxtError {
  if (!import.meta.dev && isUntrustedError(err)) {
    return createError({ status: 500, statusText: 'Internal Server Error' })
  }
  const error = createError(err as Error)
  const keepData = canSerialise(() => error.data, nuxtApp)
  // the payload has the properties of `body` rather than `body` itself
  const keepBody = canSerialise(() => ({ ...error.body }), nuxtApp)
  if (keepData && keepBody) {
    return error
  }
  const { status, statusText, message, headers, fatal, unhandled, cause, stack } = error
  return Object.assign(createError({
    status,
    statusText,
    message,
    headers,
    fatal,
    unhandled,
    cause,
    data: keepData ? error.data : undefined,
    body: keepBody ? error.body : undefined,
  }), { stack })
}

const NuxtErrorBoundaryServer = defineComponent({
  name: 'NuxtErrorBoundary',
  inheritAttrs: false,
  emits: {
    error (_error: BoundaryError) {
      return true
    },
  },
  setup (_, { slots, emit }) {
    const vm = getCurrentInstance()!
    const renderDefaultSlot = (push: Push) => ssrRenderSlot(slots, 'default', {}, null, push, vm)

    if (!ssrErrorBoundary) {
      return { renderContent: renderDefaultSlot }
    }

    const nuxtApp = useNuxtApp()
    const error = useState<NuxtError | undefined>(useId())
    const idScope = createIdScope(vm)

    if (vapor && isVaporSlot(slots.default)) {
      if (import.meta.dev) {
        renderDiagnostics.NUXT_E4024()
      }
      return { renderContent: renderDefaultSlot }
    }

    function handleError (err: unknown, target: ComponentPublicInstance | null, info: string) {
      if (!error.value && !committed) {
        error.value = toPublicError(err, nuxtApp)
        if (import.meta.dev) {
          renderDiagnostics.NUXT_E4025({ cause: err })
        }
      }
      emit('error', err as Error)
      nuxtApp.hooks.callHook('vue:error', err, target, info)?.catch(hookError => console.error('[nuxt] Error in `vue:error` hook', hookError))
      _invokeAppErrorHandler(nuxtApp, err, target, info)
    }

    let committed = false
    let renderingErrorSlot = false
    onErrorCaptured((err, target, info) => {
      if (renderingErrorSlot) {
        return
      }
      handleError(err, target, info)
      return false
    })

    function renderErrorSlot (): SSRBuffer {
      renderingErrorSlot = true
      const idStatePrefix = `${vm.appContext.config.idPrefix || 'v'}-${idScope}`
      nuxtApp.runWithContext(() => clearNuxtState(key => key.startsWith(idStatePrefix), { reset: false }))
      resetIdScope(vm, idScope)
      const { getBuffer, push } = createBuffer()
      ssrRenderSlot(slots, 'error', { error: error.value, clearError: noop, clearBoundaryError: noop }, null, push, vm)
      return getBuffer()
    }

    function renderContent (push: Push) {
      const { getBuffer, push: pushDefault } = createBuffer()
      const teleports = captureTeleports(vm, () => {
        try {
          renderDefaultSlot(pushDefault)
        } catch (err) {
          handleError(err, vm.proxy, 'render')
        }
      })

      const buffer = getBuffer()
      const selectSlot = () => {
        if (error.value) {
          teleports.discard()
          return renderErrorSlot()
        }
        committed = true
        return buffer
      }

      if (!buffer.hasAsync && !teleports.buffer.hasAsync) {
        push(selectSlot())
        return
      }

      push(settleBuffer([buffer, teleports.buffer]).then(
        selectSlot,
        (err) => {
          handleError(err, vm.proxy, 'render')
          return selectSlot()
        },
      ))
    }

    return { renderContent }
  },
  ssrRender (ctx: { renderContent: (push: Push) => void }, push: Push) {
    ctx.renderContent(push)
  },
}) as unknown as DefineSetupFnComponent<NuxtErrorBoundaryProps, NuxtErrorBoundaryEmits, NuxtErrorBoundarySlots>

export default NuxtErrorBoundaryServer
