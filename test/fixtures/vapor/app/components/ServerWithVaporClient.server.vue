<script setup lang="ts">
const props = defineProps<{ label?: string }>()
</script>

<template>
  <div data-testid="server-with-vapor-client">
    <p data-testid="server-with-vapor-label">
      {{ props.label ?? 'server' }}
    </p>
    <VaporCounter
      v-load-client
      label="vapor inside island"
    />
    <slot />
    <slot name="extra">
      <span data-testid="server-slot-fallback">fallback text</span>
    </slot>
  </div>
</template>
