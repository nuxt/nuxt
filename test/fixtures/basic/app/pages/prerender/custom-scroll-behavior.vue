<script setup lang="ts">
if (import.meta.client) {
  useRouter().options.scrollBehavior = function customScrollBehavior () { return false }
}
</script>

<template>
  <div>custom scroll behavior</div>
</template>
