<template>
  <NuxtPage v-slot="{ Component }">
    <SyncWrap v-if="wrap === 'component'">
      <component :is="Component" />
    </SyncWrap>
    <Transition v-else-if="wrap === 'transition'">
      <component :is="Component" />
    </Transition>
    <KeepAlive v-else-if="wrap === 'keepalive'">
      <component :is="Component" />
    </KeepAlive>
    <div v-else>
      <component :is="Component" />
      <Suspense>
        <GatedBlock />
      </Suspense>
    </div>
  </NuxtPage>
</template>

<script setup lang="ts">
const wrap = useRoute().query.wrap?.[0]
</script>
