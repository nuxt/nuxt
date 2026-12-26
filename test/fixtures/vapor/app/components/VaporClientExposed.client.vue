<script setup lang="ts" vapor>
const count = ref(0)
const double = () => { count.value *= 2 }
defineExpose({ count, double })
</script>

<template>
  <p data-testid="vapor-client-exposed">
    count is {{ count }}
  </p>
</template>
