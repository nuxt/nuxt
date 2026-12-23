<script setup lang="ts">
const count = ref(0)
</script>

<template>
  <main>
    <h1>CSP Report Only Static</h1>
    <button
      id="increment"
      @click="count++"
    >
      Increment
    </button>
    <span id="count">{{ count }}</span>
  </main>
</template>
