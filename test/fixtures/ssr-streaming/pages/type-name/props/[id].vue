<template>
  <section>
    <h1>props type page {{ id }}</h1>
    <slot />
  </section>
</template>

<script setup lang="ts">
definePageMeta({ props: true })

defineProps<{ id: string }>()

await new Promise(resolve => setTimeout(resolve, 10))
</script>
