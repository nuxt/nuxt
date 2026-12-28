<script setup lang="ts">
const island = ref<{ refresh: () => Promise<void> }>()
const context = { url: '/island-context', page: 1, draft: true, tags: ['a'], filter: { by: 'date' }, empty: null }
</script>

<template>
  <div>
    <NuxtIsland
      ref="island"
      name="RouteComponent"
      :context="context"
    />
    <button
      id="island-context-refresh"
      @click="island?.refresh()"
    >
      Refresh
    </button>
  </div>
</template>
