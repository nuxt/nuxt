<script setup lang="ts">
const event = import.meta.server ? useRequestEvent() : undefined
if (event) {
  const context = event.context as Record<string, unknown>
  context.marker = 'parent'
  context.nuxt = { ...(context.nuxt as Record<string, unknown> | undefined), '~marker': 'parent' }
}

const { data } = await useAsyncData(() => useRequestFetch()('/api/sub-request-metadata/child'))
</script>

<template>
  <div>
    <pre id="ip">{{ data?.ip }}</pre>
    <pre id="runtime">{{ data?.runtime }}</pre>
    <pre id="wait-until">{{ data?.waitUntil }}</pre>
    <pre id="marker">{{ data?.marker }}</pre>
    <pre id="internal">{{ data?.internal }}</pre>
    <pre id="parent-state">{{ data?.parentState }}</pre>
    <pre id="has-parent-request">{{ data?.hasParentRequest }}</pre>
  </div>
</template>
