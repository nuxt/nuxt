<script setup lang="ts">
const value = useState('value', () => (globalThis as { __value?: number }).__value)
</script>

<template>
  <div>value: {{ value }}</div>
</template>
