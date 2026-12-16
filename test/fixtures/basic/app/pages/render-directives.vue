<script setup lang="ts">
import { defineComponent, h, vShow, withDirectives } from 'vue'

const RenderVShow = defineComponent(() => () => withDirectives(
  h('div', { id: 'render-v-show', style: '' }, 'Hidden'),
  [[vShow, false]],
))
</script>

<template>
  <div>
    <RenderVShow />
  </div>
</template>
