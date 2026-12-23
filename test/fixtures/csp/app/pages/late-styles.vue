<script setup lang="ts">
const color = ref('rgb(4, 5, 6)')

useHead({
  style: [
    { innerHTML: () => `#late, #back { color: ${color.value}; }` },
    { innerHTML: '#late { letter-spacing: 3px; }', media: 'print' },
  ],
})
</script>

<template>
  <main>
    <h1 id="late">
      CSP Late Styles
    </h1>
    <StyledIsland />
    <button
      id="recolor"
      @click="color = 'rgb(7, 8, 9)'"
    >
      Recolor
    </button>
    <NuxtLink
      id="back"
      to="/cached"
    >
      Back
    </NuxtLink>
  </main>
</template>
