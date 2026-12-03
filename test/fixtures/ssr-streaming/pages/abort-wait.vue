<template>
  <div>released</div>
</template>

<script setup lang="ts">
import { useAbortWaitState } from '#shared/abort-wait'

if (import.meta.server) {
  const state = useAbortWaitState(String(useRoute().query.id))
  state.waiting = true
  await new Promise<void>((resolve) => {
    state.release = resolve
    setTimeout(resolve, 10_000)
  })
}
</script>
