<script setup>
definePageMeta({
  middleware: 'once-nav',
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
