<script setup>
definePageMeta({
  middleware: 'once-nav-plugin',
})

const counter = useState('once-plugin-mw', () => 0)
</script>

<template>
  <div>
    <div>once-nav-plugin.vue</div>
    <div>once-plugin-mw: {{ counter }}</div>
  </div>
</template>
