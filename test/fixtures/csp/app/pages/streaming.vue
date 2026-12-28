<script setup lang="ts">
definePageMeta({ alias: '/streaming-no-csp' })

const count = ref(0)
const nonce = useCspNonce()
</script>

<template>
  <main>
    <h1>CSP Streaming SSR</h1>
    <p id="nonce-present">
      {{ Boolean(nonce) }}
    </p>
    <Suspense>
      <AsyncBlock />
      <template #fallback>
        <span>Loading...</span>
      </template>
    </Suspense>
    <button
      id="increment"
      @click="count++"
    >
      Increment
    </button>
    <span id="count">{{ count }}</span>
  </main>
</template>
