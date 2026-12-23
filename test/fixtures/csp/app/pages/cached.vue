<script setup lang="ts">
const count = ref(0)
const nonce = useCspNonce()
</script>

<template>
  <main>
    <h1>CSP Cached SSR</h1>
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
      id="nav-late"
      to="/late-styles"
    >
      Late styles
    </NuxtLink>
  </main>
</template>
