import { describe, expect, it, vi } from 'vitest'

vi.mock('#app/nuxt', () => ({
  useNuxtApp: () => ({}),
}))

const { createAnnouncer } = await import('../src/app/composables/announcer.ts')

describe('createAnnouncer', () => {
  it('uses polite by default when set is called without politeness', () => {
    const announcer = createAnnouncer()
    expect(announcer.politeness.value).toBe('polite')
    announcer.set('Changes have been saved')
    expect(announcer.politeness.value).toBe('polite')
    expect(announcer.message.value).toBe('Changes have been saved')
  })

  it('keeps the configured default politeness when set is called without politeness', () => {
    const announcer = createAnnouncer({ politeness: 'assertive' })
    announcer.set('Changes have been saved')
    expect(announcer.politeness.value).toBe('assertive')
    expect(announcer.message.value).toBe('Changes have been saved')

    announcer.set('Quiet update', 'off')
    expect(announcer.politeness.value).toBe('off')

    announcer.set('Saved again')
    expect(announcer.politeness.value).toBe('assertive')

    announcer.polite('Polite once')
    expect(announcer.politeness.value).toBe('polite')

    announcer.set('Default again')
    expect(announcer.politeness.value).toBe('assertive')

    announcer._cleanup()
    expect(announcer.politeness.value).toBe('assertive')
    expect(announcer.message.value).toBe('')
  })
})
