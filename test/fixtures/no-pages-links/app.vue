<script setup lang="ts">
import type { NuxtFallbackRouter } from 'nuxt/app'

const to = computed(() => useRoute().query.to?.[0] ?? '/')
const router: NuxtFallbackRouter = useRouter()
void router
</script>

<template>
  <div>
    <NuxtLink
      v-slot="{ href }"
      :to="to"
      custom
    >
      <a
        data-link="custom"
        :href="href ?? undefined"
      >custom</a>
    </NuxtLink>
    <NuxtLink
      data-link="default"
      :to="to"
    >
      default
    </NuxtLink>
    <NuxtLink
      data-link="blank"
      :to="to"
      target="_blank"
    >
      blank
    </NuxtLink>
  </div>
</template>
