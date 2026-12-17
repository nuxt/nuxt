<script setup lang="ts">
const route = useRoute()
definePage({
  name: 'welcome',
  path: '/hello',
  alias: ['/hi'],
  meta: { title: 'Welcome' },
})
</script>

<template>
  <div>
    <h1>welcome-page</h1>
    <p id="name">
      {{ route.name }}
    </p>
    <p id="title">
      {{ route.meta.title }}
    </p>
  </div>
</template>
