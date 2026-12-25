<script setup>
definePageMeta({
  middleware: 'once-nav-redir',
})

const counter = useState('once-redir', () => 0)
</script>

<template>
  <div>
    <div>navigate-once-redir-dest.vue</div>
    <div>once-redir: {{ counter }}</div>
  </div>
</template>
