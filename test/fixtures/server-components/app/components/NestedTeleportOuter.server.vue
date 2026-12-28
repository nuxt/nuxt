<template>
  <div class="nested-teleport-outer">
    <NestedTeleport name="plain" />
    <NestedTeleport name="slotted">
      <b>outer slot</b>
    </NestedTeleport>
    <SlotBox v-load-client>
      <NestedTeleport name="client-slot" />
    </SlotBox>
    <slot>
      <NestedTeleport name="fallback" />
    </slot>
  </div>
</template>
