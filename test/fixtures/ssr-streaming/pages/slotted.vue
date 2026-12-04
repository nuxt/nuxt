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
        <AsyncBlock
          name="slot sibling"
          :delay="300"
          :progress="100"
        />
      </Suspense>
    </div>
  </NuxtPage>
</template>

<script setup lang="ts">
const wrap = useRoute().query.wrap
</script>
