<script lang="ts">
performance.mark('evaluated:layout')

export default {}
</script>

<template>
  <main id="alt-layout">
    <slot />
  </main>
</template>

<style>
body {
  caret-color: rgb(1, 2, 3);
}
</style>
