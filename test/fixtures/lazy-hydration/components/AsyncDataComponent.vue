<template>
  <div :data-testid="`async-data-${name}`">
    {{ data }}, {{ mounted ? 'mounted' : 'not mounted' }}
  </div>
</template>

<script setup lang="ts">
const props = withDefaults(defineProps<{ name: string, server?: boolean, cacheMode?: 'default' | 'custom-hydrating' | 'bypass' }>(), { server: true, cacheMode: 'default' })

const mounted = ref(false)
onMounted(() => { mounted.value = true })

const { data } = await useAsyncData(
  `lazy-hydration-${props.name}`,
  () => Promise.resolve(import.meta.server ? 'fetched on server' : 'fetched on client'),
  {
    server: props.server,
    ...(props.cacheMode === 'custom-hydrating' && {
      default: () => 'fallback',
      getCachedData: (key, nuxtApp) => nuxtApp.isHydrating ? nuxtApp.payload.data[key] : undefined,
    }),
    ...(props.cacheMode === 'bypass' && {
      default: () => 'fallback',
      getCachedData: () => undefined,
    }),
  },
)
</script>
