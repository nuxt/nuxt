<script setup lang="ts">
await new Promise(resolve => setTimeout(resolve, 25))
useHead({
  style: [{ innerHTML: '.streamed-style { color: rgb(16, 128, 64); }' }],
})
</script>

<template>
  <p
    id="async-block"
    class="streamed-style"
  >
    Streamed async block
  </p>
</template>
