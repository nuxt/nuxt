<script setup lang="ts">
const injected = '<scr' + 'ipt>window.__untrustedRan = true</scr' + 'ipt>'
</script>

<template>
  <main>
    <h1>Untrusted Script Test</h1>
    <!-- eslint-disable vue/no-v-html -->
    <div
      id="injected"
      v-html="injected"
    />
    <!-- eslint-enable vue/no-v-html -->
  </main>
</template>
