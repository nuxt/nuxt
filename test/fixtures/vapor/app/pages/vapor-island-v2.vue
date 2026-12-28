<script setup lang="ts" vapor>
const slotCount = ref(0)
</script>

<template>
  <div>
    <h1 data-testid="page-title">
      Vapor page with island v2
    </h1>
    <ServerWithVaporClient label="v2 in vapor page">
      <button
        data-testid="vapor-page-island-slot-button"
        @click="slotCount++"
      >
        vapor slot count is {{ slotCount }}
      </button>
    </ServerWithVaporClient>
  </div>
</template>
