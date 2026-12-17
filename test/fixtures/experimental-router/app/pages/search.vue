<script setup lang="ts">
definePage({
  params: { query: { q: { parser: 'len' } } },
})
const route = useRoute()
</script>

<template>
  <p id="query-parser">
    query-{{ (route.params as { q?: number }).q }}
  </p>
</template>
