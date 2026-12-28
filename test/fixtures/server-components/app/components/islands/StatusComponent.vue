<template>
  <p>island content</p>
</template>

<script setup lang="ts">
const props = defineProps<{ status: number }>()

setResponseStatus(useRequestEvent()!, props.status)
</script>
