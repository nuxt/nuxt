<script setup lang="ts">
useResponseHeader('cache-control').value = 'public, s-maxage=600'
</script>

<template>
  <h1>CSP Page Stored By A CDN</h1>
</template>
