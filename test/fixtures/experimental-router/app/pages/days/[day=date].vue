<script setup lang="ts">
const route = useRoute('/days/[day=date]')
const weekday = computed(() => route.params.day.getUTCDay())
</script>

<template>
  <div>day-{{ weekday }}</div>
</template>
