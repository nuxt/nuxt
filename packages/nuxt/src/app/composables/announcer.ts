import type { Ref } from 'vue'
import { computed, getCurrentScope, onScopeDispose, shallowRef } from 'vue'
import { useNuxtApp } from '../nuxt'

export type AnnouncerPoliteness = 'assertive' | 'polite' | 'off'

export type NuxtAnnouncerOpts = {
  /** @default 'polite' */
  politeness?: AnnouncerPoliteness
}

export type NuxtAnnouncer = {
  /**
   * The message currently attached to the active politeness channel.
   * Kept for backwards compatibility; prefer `politeMessage` / `assertiveMessage`.
   */
  message: Ref<string>
  /**
   * The message held by the polite channel (`role="status"`).
   */
  politeMessage: Ref<string>
  /**
   * The message held by the assertive channel (`role="alert"`).
   */
  assertiveMessage: Ref<string>
  politeness: Ref<AnnouncerPoliteness>
  set: (message: string, politeness?: AnnouncerPoliteness) => void
  polite: (message: string) => void
  assertive: (message: string) => void
  _cleanup: () => void
}

type AnnouncerChannel = 'polite' | 'assertive'

/** @internal */
export function createAnnouncer (opts: NuxtAnnouncerOpts = {}): NuxtAnnouncer {
  // Two independent channels: a polite region and an assertive region never
  // share state, so a polite message cannot be overwritten by an assertive one.
  const politeMessage = shallowRef('')
  const assertiveMessage = shallowRef('')
  const politeness = shallowRef<AnnouncerPoliteness>(opts.politeness || 'polite')

  // Backwards-compatible view over the channel matching the current politeness.
  const message = computed(() => politeness.value === 'assertive'
    ? assertiveMessage.value
    : politeMessage.value)

  const restores: Record<AnnouncerChannel, ReturnType<typeof setTimeout> | undefined> = {
    polite: undefined,
    assertive: undefined,
  }
  const pendingMessages: Record<AnnouncerChannel, string | undefined> = {
    polite: undefined,
    assertive: undefined,
  }

  function channelFor (politenessSetting: AnnouncerPoliteness): AnnouncerChannel {
    return politenessSetting === 'assertive' ? 'assertive' : 'polite'
  }

  function refFor (channel: AnnouncerChannel): Ref<string> {
    return channel === 'assertive' ? assertiveMessage : politeMessage
  }

  function set (messageValue: string = '', politenessSetting: AnnouncerPoliteness = 'polite') {
    politeness.value = politenessSetting

    if (politenessSetting === 'off') {
      return
    }

    const channel = channelFor(politenessSetting)
    const target = refFor(channel)

    clearTimeout(restores[channel])

    // a live region is only announced when its content changes
    if (import.meta.client && messageValue && (target.value === messageValue || (target.value === '' && pendingMessages[channel] === messageValue))) {
      pendingMessages[channel] = messageValue
      target.value = ''
      restores[channel] = setTimeout(() => {
        restores[channel] = undefined
        pendingMessages[channel] = undefined
        target.value = messageValue
      }, 100)
      return
    }

    pendingMessages[channel] = undefined
    target.value = messageValue
  }

  return {
    message,
    politeMessage,
    assertiveMessage,
    politeness,
    set,
    polite: msg => set(msg, 'polite'),
    assertive: msg => set(msg, 'assertive'),
    _cleanup () {
      clearTimeout(restores.polite)
      clearTimeout(restores.assertive)
      pendingMessages.polite = undefined
      pendingMessages.assertive = undefined
      politeMessage.value = ''
      assertiveMessage.value = ''
      politeness.value = opts.politeness || 'polite'
    },
  }
}

/** @internal */
export function useSharedAnnouncer (key: '_announcer' | '_routeAnnouncer', opts: NuxtAnnouncerOpts, create: () => NuxtAnnouncer): Omit<NuxtAnnouncer, '_cleanup'> {
  const nuxtApp = useNuxtApp()
  const announcer = nuxtApp[key] ||= create()

  if (opts.politeness && opts.politeness !== announcer.politeness.value) {
    announcer.politeness.value = opts.politeness
  }

  if (import.meta.client && getCurrentScope()) {
    const depsKey = `${key}Deps` as const
    nuxtApp[depsKey] = (nuxtApp[depsKey] || 0) + 1
    onScopeDispose(() => {
      if (--nuxtApp[depsKey]! === 0) {
        announcer._cleanup()
        delete nuxtApp[key]
      }
    })
  }

  return announcer
}

/**
 * Composable for announcing messages to screen readers
 * @since 4.4.2
 * @example
 * const { polite, assertive } = useAnnouncer()
 * polite('Item saved successfully')
 * assertive('Error: Form is invalid')
 */
export function useAnnouncer (opts: NuxtAnnouncerOpts = {}): Omit<NuxtAnnouncer, '_cleanup'> {
  return useSharedAnnouncer('_announcer', opts, () => createAnnouncer(opts))
}
