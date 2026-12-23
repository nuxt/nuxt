<script setup lang="ts">
const results = useState<Record<string, unknown>>('cookie-util-results', () => ({}))

if (import.meta.server) {
  useCookie('util-set-after-ref')

  results.value = {
    incoming: $cookie.get('util-incoming'),
    incomingJson: $cookie.get('util-incoming-json'),
    incomingParsedJson: $cookie.get('util-incoming-json', { serializer: 'json' }),
    hasIncoming: $cookie.has('util-incoming'),
    hasMissing: $cookie.has('util-missing'),
  }

  $cookie.set('util-set', 'a b', { maxAge: 60 })
  results.value.readAfterSet = $cookie.get('util-set')
  results.value.useCookieAfterSet = useCookie('util-set').value

  $cookie.set('util-set-twice', 'first')
  $cookie.set('util-set-twice', 'second')

  $cookie.set('util-set-after-ref', 'from-util')

  $cookie.remove('util-incoming')
  results.value.hasAfterRemove = $cookie.has('util-incoming')
  results.value.useCookieAfterRemove = useCookie('util-incoming').value ?? 'empty'

  $cookie.remove('util-missing')

  const prefixedOptions = { path: '/scoped', encode: (v?: string | null) => `x-${v}`, decode: (v?: string | null) => v?.slice(2) }
  const prefixed = $cookie.create(prefixedOptions)
  const usePrefixedCookie = createUseCookie(prefixedOptions)
  prefixed.set('util-prefixed', 'hi')
  results.value.prefixedRaw = $cookie.get('util-prefixed', { decode: v => v })
  results.value.prefixedRead = prefixed.get('util-prefixed')
  results.value.prefixedRef = usePrefixedCookie('util-prefixed').value
  usePrefixedCookie('util-prefixed-ref').value = 'from-ref'

  $cookie.set('util-expired', 'live')
  $cookie.set('util-expired', 'gone', { maxAge: 0 })
  results.value.hasAfterExpired = $cookie.has('util-expired')
  results.value.getAfterExpired = $cookie.get('util-expired') ?? 'empty'

  results.value.allKeys = Object.keys($cookie.getAll()).filter(key => key.startsWith('util-')).sort()
}
</script>

<template>
  <pre id="results">{{ JSON.stringify(results) }}</pre>
</template>
