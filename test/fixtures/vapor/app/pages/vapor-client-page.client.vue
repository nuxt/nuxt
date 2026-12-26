<script setup lang="ts" vapor>
definePageMeta({ title: 'Vapor client page' })

const count = ref(0)
</script>

<template>
  <button
    data-testid="vapor-client-page"
    @click="count++"
  >
    count is {{ count }}
  </button>
</template>
