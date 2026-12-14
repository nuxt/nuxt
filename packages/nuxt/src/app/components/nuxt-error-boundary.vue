<template>
  <slot
    v-if="error"
    v-bind="{ error, clearError, clearBoundaryError: clearError }"
    name="error"
  />

  <slot
    v-else
    name="default"
  />
</template>

<script setup lang="ts">
import { getCurrentInstance, onErrorCaptured, onMounted, shallowRef, useId } from 'vue'
import { useNuxtApp } from '../nuxt'
import { onNuxtReady } from '../composables/ready'
import { useState } from '../composables/state'
import type { NuxtError } from '#app/composables/error'
import { createIdScope } from './utils'
import { ssrErrorBoundary } from '#build/nuxt.config.mjs'

type BoundaryError = Error & Partial<Pick<NuxtError, 'status' | 'statusText' | 'data' | 'cause' | 'fatal'>>

defineOptions({
  name: 'NuxtErrorBoundary',
  inheritAttrs: false,
})

const props = defineProps<{
  /**
   * When the error was caught during server-side rendering, re-render the default slot on the
   * client once mounted (falling back to the `#error` slot again if it throws there too).
   */
  retryOnClient?: boolean
}>()

const emit = defineEmits<{
  error: [error: BoundaryError]
}>()

defineSlots<{
  error(props: {
    /** The error that was caught. Errors created with `createError` also carry `status`, `statusText`, `data`, `cause` and `fatal`. */
    error: BoundaryError
    /** Clears the boundary's error and re-renders the default slot. */
    clearBoundaryError: () => void
    /** @deprecated Use `clearBoundaryError` instead. */
    clearError: () => void
  }): any
  default(): any
}>()

const error = shallowRef<BoundaryError | null>(null)

function clearError () {
  error.value = null
}

if (import.meta.client) {
  const nuxtApp = useNuxtApp()
  // after a retry, the default slot is rendered by a client patch rather than by hydration
  let retried = false

  if (ssrErrorBoundary) {
    // written by the server component when its default slot threw
    const ssrError = useState<NuxtError | undefined>(useId())
    createIdScope(getCurrentInstance()!)
    if (ssrError.value) {
      error.value = ssrError.value
      ssrError.value = undefined

      if (props.retryOnClient) {
        onMounted(() => {
          retried = true
          clearError()
        })
      }
    }
  }

  function handleError (...args: Parameters<Parameters<typeof onErrorCaptured<Error>>[0]>) {
    const [err, instance, info] = args

    emit('error', err)

    nuxtApp.hooks.callHook('vue:error', err, instance, info)

    error.value = err
  }

  onErrorCaptured((err, instance, info) => {
    if (retried || !nuxtApp.isHydrating) {
      handleError(err, instance, info)
    } else {
      onNuxtReady(() => handleError(err, instance, info))
    }

    return false
  })
}

defineExpose({
  error,
  /** @deprecated Use `clearBoundaryError` instead. */
  clearError,
  clearBoundaryError: clearError,
})
</script>
