<script setup lang="ts">
const nuxtApp = useNuxtApp()
const stack = await nuxtApp.runWithContext(() => new Error('trace').stack)
const isNative = useState('native', () => !!stack?.includes('?nuxt-runtime='))
</script>

<template>
  <div>native: {{ isNative }}</div>
</template>
