<template>
  <div data-testid="never-rendered">
    unreachable
  </div>
</template>

<script setup lang="ts">
await new Promise(resolve => setTimeout(resolve, import.meta.server ? 150 : 0))

if (import.meta.server) {
  throw Object.assign(new Error('[GET] "http://internal-api:8080/secrets": 502 Bad Gateway'), {
    name: 'FetchError',
    status: 502,
    statusText: 'Bad Gateway',
    data: { token: 'upstream-secret' },
  })
}
</script>
