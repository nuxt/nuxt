<template>
  <div data-testid="never-rendered">
    unreachable
  </div>
</template>

<script setup lang="ts">
await new Promise(resolve => setTimeout(resolve, import.meta.server ? 150 : 0))

if (import.meta.server) {
  throw new Error('Mid-stream unhandled failure')
}
</script>
