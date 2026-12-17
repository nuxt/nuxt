<script setup lang="ts">
definePage({ meta: { middleware: 'track', section: 'users' } })
const route = useRoute()
</script>

<template>
  <div>
    <h1>experimental-router-user-{{ (route.params as { id?: string }).id }}</h1>
    <p id="query">
      {{ route.query.tab }}
    </p>
    <p id="middleware">
      {{ route.meta.tracked }}
    </p>
    <p id="section">
      {{ route.meta.section }}
    </p>
  </div>
</template>
