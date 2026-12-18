<template>
  <div>
    <h1 data-testid="title">
      Item {{ data }}
    </h1>
    <Suspense>
      <AsyncBlock
        name="slow item child"
        :delay="300"
        :progress="100"
        :gate="gate"
      />
    </Suspense>
  </div>
</template>

<script setup lang="ts">
const route = useRoute()
const gate = typeof route.query.gate === 'string' ? route.query.gate : undefined
const { data, error } = await useFetch(() => `/api/item/${route.params.id}`, { key: `item-${route.params.id}` })
if (error.value?.status === 404) {
  throw createError({ status: 404, statusText: 'Item not found', fatal: true })
}
</script>
