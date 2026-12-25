<script setup>
definePageMeta({
  middleware: 'once-nav-skip',
})

const counter = useState('once-mw-skip', () => 0)
</script>

<template>
  <div>
    <div>once-nav-skip.vue</div>
    <div>once-mw-skip: {{ counter }}</div>
    <NuxtLink
      id="once-nav-skip-next"
      to="/once-nav-skip?n=1"
    >
      next
    </NuxtLink>
  </div>
</template>
