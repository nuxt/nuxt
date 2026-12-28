<script setup lang="ts">
const count = ref(0)
const nonce = useCspNonce()

useHead({
  link: [
    { rel: 'canonical', href: 'https://example.com/' },
  ],
  script: [
    { innerHTML: 'window.__headScriptRan = true' },
    { type: 'application/ld+json', innerHTML: JSON.stringify({ '@context': 'https://schema.org', '@type': 'WebSite' }) },
  ],
  style: [
    { innerHTML: '.csp-styled { color: rgb(0, 128, 0); }' },
  ],
})
</script>

<template>
  <main>
    <h1
      class="csp-styled"
      :style="{ fontWeight: '600' }"
    >
      CSP Strict SSR
    </h1>
    <p id="nonce-present">
      {{ Boolean(nonce) }}
    </p>
    <button
      id="increment"
      @click="count++"
    >
      Increment
    </button>
    <span id="count">{{ count }}</span>
    <NuxtLink
      id="nav-client"
      to="/client-nav"
    >
      Go to client nav
    </NuxtLink>
  </main>
</template>
