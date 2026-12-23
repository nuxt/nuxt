<script setup lang="ts">
import { useState } from '#app'
import { useState as useAppState } from 'nuxt/app'
import { useState as useComposablesState } from '#app/composables'

const first = useState(() => 'first')
const second = useAppState(() => 'second')
const third = useComposablesState(() => 'third')
</script>

<template>
  <div>{{ `${first}:${second}:${third}` }}</div>
</template>
