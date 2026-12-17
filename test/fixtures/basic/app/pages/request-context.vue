<script setup lang="ts">
const outer = useRequestEvent()?.context.marker
const { data: inner } = await useFetch('/api/context-marker')
</script>

<template>
  <div>
    <pre id="outer">{{ outer }}</pre>
    <pre id="inner">{{ inner }}</pre>
  </div>
</template>
