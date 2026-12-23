<template>
  <p id="late-failure">
    late failure
  </p>
</template>

<script setup lang="ts">
const props = defineProps<{ shape: 'unhandled' | 'unhandled-data' | 'upstream' | 'created' | 'exposed' }>()

await new Promise(resolve => setTimeout(resolve, import.meta.server ? 50 : 0))

if (import.meta.server) {
  switch (props.shape) {
    case 'unhandled':
      throw new Error('a private message')
    case 'unhandled-data':
      throw Object.assign(new Error('a private message'), { data: { token: 'super-secret' } })
    case 'upstream':
      throw Object.assign(new Error('[GET] "http://internal-api:8080/secrets": 502 Bad Gateway'), {
        name: 'FetchError',
        status: 502,
        statusText: 'Bad Gateway',
        data: { token: 'super-secret' },
      })
    case 'created':
      throw createError({ message: 'a private message', data: { token: 'super-secret' } })
    case 'exposed':
      throw createError({ status: 404, statusText: 'Not Found', message: 'nothing here', data: { hint: 'visible' } })
  }
}
</script>
