<script setup lang="ts" generic="T">
defineProps<{ items: T[] }>()
defineSlots<{ item(props: { item: T }): any }>()
defineEmits<{ select: [item: T] }>()
defineExpose<{ getFirst: () => T | undefined }>({ getFirst: () => undefined })
</script>

<template>
  <template
    v-for="(item, index) in items"
    :key="index"
  >
    <slot
      name="item"
      :item="item"
    />
  </template>
</template>
