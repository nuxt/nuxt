<script setup lang="ts">
const count = ref(0)

useHead({
  script: [
    { innerHTML: 'window.__staticHeadScriptRan = true' },
  ],
  style: [
    { innerHTML: '.static-styled { color: rgb(0, 0, 255); }' },
  ],
})
</script>

<template>
  <main>
    <h1 class="static-styled">
      CSP SSG Prerendered
    </h1>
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
