<script setup lang="ts">
import marker from '#og-marker'

const title = useOgTitle()
</script>

<template>
  <div class="og-card">
    <h1>{{ title }}</h1>
    <OgBadge />
    <p>{{ marker }}</p>
  </div>
</template>
