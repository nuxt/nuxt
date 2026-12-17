<script setup lang="ts">
definePage({
  props: true,
  params: { path: { id: 'len' } },
})
const props = defineProps<{ id: number }>()
</script>

<template>
  <p id="props">
    props-{{ props.id }}
  </p>
</template>
