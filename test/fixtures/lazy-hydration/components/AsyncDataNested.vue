<template>
  <div>
    <span :data-testid="`async-data-${name}`">
      {{ first }} / {{ second }}, {{ mounted ? 'mounted' : 'not mounted' }}
    </span>
    <AsyncDataComponent :name="`${name}-child`" />
    <LazyAsyncDataComponent :name="`${name}-lazy-child`" />
  </div>
</template>

<script setup lang="ts">
const props = defineProps<{ name: string }>()

const mounted = ref(false)
onMounted(() => { mounted.value = true })

const fetchedOn = () => Promise.resolve(import.meta.server ? 'fetched on server' : 'fetched on client')
const { data: first } = await useAsyncData(`lazy-hydration-${props.name}-first`, fetchedOn)
// a later macrotask: the component must still count as hydrating when its setup resumes
await new Promise(resolve => setTimeout(resolve, 50))
const { data: second } = await useAsyncData(`lazy-hydration-${props.name}-second`, fetchedOn)
</script>
