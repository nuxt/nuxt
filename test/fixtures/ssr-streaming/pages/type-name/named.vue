<template>
  <div>
    <h1 :data-attr="$attrs['data-fallthrough']">
      named type page
    </h1>
  </div>
</template>

<script setup lang="ts">
defineOptions({ name: 'NamedTypePage', inheritAttrs: false })

await new Promise(resolve => setTimeout(resolve, 10))
</script>
