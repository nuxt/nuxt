<script setup lang="ts">
useResponseHeader('cache-control').value = 'public, s-maxage=600'

const nuxtApp = useNuxtApp()
useHead(() => ({
  style: [{ innerHTML: 'h1 { color: green; }', nonce: useCspNonce(nuxtApp) }],
}))
</script>

<template>
  <h1>CSP Page Stored By A CDN</h1>
</template>
