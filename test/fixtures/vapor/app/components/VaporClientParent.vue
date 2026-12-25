<script setup lang="ts" vapor>
const label = ref('label')
const child = ref()
const exposed = ref()
</script>

<template>
  <div data-testid="vapor-parent">
    <VaporClient
      ref="child"
      :label="label"
      class="from-parent"
      @ping="label = $event; exposed = child.exposed"
    >
      slot
    </VaporClient>
    <VdomClient class="from-parent" />
    <span data-testid="exposed">{{ exposed }}</span>
  </div>
</template>
