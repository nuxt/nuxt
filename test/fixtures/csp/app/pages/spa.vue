<script setup lang="ts">
const count = ref(0)
</script>

<template>
  <main>
    <h1 id="spa-heading">
      CSP SPA Route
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
