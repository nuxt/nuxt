<template>
  <NuxtPage v-slot="{ Component }">
    <p data-testid="type-name">
      {{ optionsOf(Component).name }}
    </p>
    <p data-testid="type-__name">
      {{ optionsOf(Component).__name }}
    </p>
    <p data-testid="type-inherit-attrs">
      {{ optionsOf(Component).inheritAttrs }}
    </p>
    <p data-testid="type-props-id">
      {{ Component.props?.id }}
    </p>
    <component
      :is="Component"
      :key="optionsOf(Component).name"
      data-fallthrough="from-slot"
    >
      <template #default>
        content from the slot
      </template>
    </component>
  </NuxtPage>
</template>

<script setup lang="ts">
import type { VNode } from 'vue'

const optionsOf = (vnode: VNode) => vnode.type as { name?: string, __name?: string, inheritAttrs?: boolean }
</script>
