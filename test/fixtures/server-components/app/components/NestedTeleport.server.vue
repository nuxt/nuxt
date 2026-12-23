<script setup lang="ts">
defineProps<{ name: string }>()
</script>

<template>
  <div class="nested-teleport">
    {{ name }}
    <Teleport to="body">
      <p :id="`teleported-${name}`">
        {{ name }} <slot />
      </p>
    </Teleport>
  </div>
</template>
