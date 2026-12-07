<template>
  <div :data-testid="`async-data-${name}`">
    {{ data }}, {{ mounted ? 'mounted' : 'not mounted' }}
  </div>
</template>

<script setup lang="ts">
const props = withDefaults(defineProps<{ name: string, server?: boolean }>(), { server: true })

const mounted = ref(false)
onMounted(() => { mounted.value = true })

const { data } = await useAsyncData(`lazy-hydration-${props.name}`, () => Promise.resolve(import.meta.server ? 'fetched on server' : 'fetched on client'), { server: props.server })
</script>
