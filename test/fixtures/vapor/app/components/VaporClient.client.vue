<script setup lang="ts" vapor>
defineProps<{ label: string }>()
const emit = defineEmits<{ ping: [value: string] }>()
defineExpose({ exposed: 'exposed-ok' })
const { data } = await useAsyncData('vapor-client', () => Promise.resolve('fetched'), { server: false })
const afterAwait = data.value ?? 'undefined'
</script>

<template>
  <button
    data-testid="vapor-client"
    @click="emit('ping', 'pong')"
  >
    {{ label }} {{ afterAwait }} <slot />
  </button>
</template>
