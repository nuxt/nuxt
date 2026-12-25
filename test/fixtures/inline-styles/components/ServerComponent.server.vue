<script setup lang="ts">
import { LazyServerLazyChild } from '#components'
</script>

<template>
  <div class="island-parent">
    <NormalComponent />
    <LazyServerLazyChild />
  </div>
</template>

<style>
.island-parent {
  --island-parent-token: parent;
}
</style>
