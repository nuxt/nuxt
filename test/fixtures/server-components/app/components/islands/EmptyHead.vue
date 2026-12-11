<script setup lang="ts">
useHead({
  link: [{ rel: 'preconnect', href: 'https://example.com' }],
})
useHead({
  link: undefined,
})
useHead(() => null)
</script>

<template>
  <div id="empty-head-island">
    empty head
  </div>
</template>
