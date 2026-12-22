<script setup lang="ts">
const statuses = [403, 204]
</script>

<template>
  <div>
    <NuxtIsland
      v-for="status in statuses"
      :key="status"
      name="StatusComponent"
      :props="{ status }"
    >
      <template #fallback="{ error }">
        <p>Island {{ status }} failed with {{ (error as { status?: number } | undefined)?.status }}</p>
      </template>
    </NuxtIsland>
  </div>
</template>
