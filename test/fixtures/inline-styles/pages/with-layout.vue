<script setup lang="ts">
definePageMeta({
  layout: 'styled',
})
</script>

<template>
  <main class="with-layout">
    <SharedBox class="with-layout-override" />
  </main>
</template>

<style scoped>
.with-layout-override {
  --inline-with-layout-token: with-layout;
}
</style>
