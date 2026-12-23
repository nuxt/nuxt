<template>
  <div class="forwarded-slots-middle">
    <ForwardedSlotsInner label="deep">
      <template #default="{ label }">
        <slot
          name="deep"
          :label="label"
        />
      </template>
    </ForwardedSlotsInner>
  </div>
</template>
