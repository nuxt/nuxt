<template>
  <p>forbidden content</p>
</template>

<script setup lang="ts">
setResponseStatus(useRequestEvent()!, 403, 'Members only')
</script>
