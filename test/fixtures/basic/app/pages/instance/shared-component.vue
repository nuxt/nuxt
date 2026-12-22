<script setup lang="ts">
const query = useRoute().query
await awaitSharedRound(String(query.id), Number(query.hops || 0))
const user = useRequestHeader('x-user')
</script>

<template>
  <p
    id="user"
    v-text="user"
  />
</template>
