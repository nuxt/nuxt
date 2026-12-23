<script setup lang="ts">
if (import.meta.server && useRoute().path.includes('/session/')) {
  useResponseHeader('cache-control').value = 'private, no-store'
}
</script>

<template>
  <p id="error">
    static-routes-error
  </p>
</template>
