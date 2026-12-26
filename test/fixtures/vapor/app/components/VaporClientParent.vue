<script setup lang="ts" vapor>
const label = ref('label')
const child = ref()
onMounted(() => {
  child.value.count = 2
  child.value.double()
})
</script>

<template>
  <div data-testid="vapor-parent">
    <VaporClient
      :label="label"
      class="from-parent"
      @ping="label = $event"
    >
      slot
    </VaporClient>
    <VaporClientExposed ref="child" />
    <VdomClient class="from-parent" />
  </div>
</template>
