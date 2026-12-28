<script lang="ts">
import { defineComponent } from 'vue'
import { LazyWithTypes } from '#components'

export default defineComponent({
  components: {
    LazyWithTypes,
  },
  props: {
    count: Number,
  },
})
</script>

<template>
  <LazyWithTypes :a-prop="count" />
</template>
