<script setup lang="ts">
import { defineComponent, h, vShow, withDirectives } from 'vue'

const RenderProbe = defineComponent(() => () => withDirectives(
  h('div', { id: 'render-v-show', style: '' }, 'Hidden'),
  [[vShow, false]],
))
</script>

<template>
  <div>dev server fs fixture</div>
  <RenderProbe />
</template>
