<script setup lang="ts">
const origin = useRequestURL().origin
useHead({ link: [{ rel: 'stylesheet', href: '/host-style.css' }] })
</script>

<template>
  <div id="remote-island-guards-page">
    <NuxtIsland
      name="MultiServerCounter"
      :props="{ blockId: 'redirecting-island', multiplier: 1 }"
      :source="`${origin}/redirecting-remote`"
    >
      <template #fallback="{ error }">
        <p id="redirecting-fallback">
          Redirecting island failed: {{ !!error }}
        </p>
      </template>
    </NuxtIsland>
    <NuxtIsland
      name="MultiServerCounter"
      :props="{ blockId: 'hostile-island', multiplier: 1 }"
      :source="`${origin}/hostile-remote`"
    />
  </div>
</template>
