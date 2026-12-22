<script setup lang="ts">
</script>

<template>
  <NuxtIsland name="ForbiddenComponent">
    <template #fallback="{ error }">
      <p>Island failed with {{ (error as { status?: number } | undefined)?.status }}</p>
    </template>
  </NuxtIsland>
</template>
