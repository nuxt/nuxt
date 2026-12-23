<script setup lang="ts">
const slotCount = ref(0)
</script>

<template>
  <div>
    <h1 data-testid="page-title">
      Island v2
    </h1>
    <ServerWithVaporClient label="v2 server">
      <button
        data-testid="island-v2-slot-button"
        @click="slotCount++"
      >
        slot count is {{ slotCount }}
      </button>
    </ServerWithVaporClient>
    <VaporCounter label="vapor sibling of v2 island" />
  </div>
</template>
