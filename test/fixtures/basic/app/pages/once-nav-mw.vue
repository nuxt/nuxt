<script setup>
definePageMeta({
  middleware: 'once-nav-mw',
})

const counter = useState('once-mw', () => 0)
</script>

<template>
  <div>
    <div>once-nav-mw.vue</div>
    <div>once-mw: {{ counter }}</div>
  </div>
</template>
