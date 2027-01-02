<script setup lang="ts">
const nuxtApp = useNuxtApp()
useResponseHeader('cache-control').value = 'public, s-maxage=600'

useHead(() => ({
  style: [{ innerHTML: '.cdn-page-head { color: rgb(0, 128, 128); }', nonce: useCspNonce(nuxtApp) }],
}))
</script>

<template>
  <h1 class="cdn-page-head">
    CSP Page Stored By A CDN
  </h1>
</template>
