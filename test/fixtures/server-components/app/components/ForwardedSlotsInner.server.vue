<script setup lang="ts">
defineProps<{ label?: string }>()
</script>

<template>
  <div class="forwarded-slots-inner">
    <slot :label="label">
      <i>inner fallback</i>
    </slot>
  </div>
</template>
