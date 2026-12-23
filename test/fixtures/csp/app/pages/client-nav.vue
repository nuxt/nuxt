<script setup lang="ts">
const count = ref(0)

useHead({
  style: [{ innerHTML: '.nav-styled { color: rgb(128, 0, 128); }' }],
  script: [{ innerHTML: 'window.__navScriptRan = true' }],
})
</script>

<template>
  <main>
    <h1
      id="nav-heading"
      class="nav-styled nav-scoped"
    >
      CSP Client Navigation
    </h1>
    <button
      id="increment"
      @click="count++"
    >
      Increment
    </button>
    <span id="count">{{ count }}</span>
  </main>
</template>

<style scoped>
.nav-scoped {
  letter-spacing: 1px;
}
</style>
