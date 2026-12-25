<script setup>
definePageMeta({
  middleware: defineNuxtRouteMiddleware(async () => {
    const counter = useState('once-middleware', () => 0)
    await callOnce('once-middleware', () => { counter.value++ }, { mode: 'navigation' })
  }),
})

const counter = useState('once-middleware')
</script>

<template>
  <div>
    <div>once-middleware: {{ counter }}</div>
    <NuxtLink to="/once-nav-middleware?next">
      next
    </NuxtLink>
  </div>
</template>
