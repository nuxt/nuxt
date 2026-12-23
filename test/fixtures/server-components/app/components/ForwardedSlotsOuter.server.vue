<template>
  <div>
    <div class="forwarded-default">
      <ForwardedSlotsInner>
        <slot>outer fallback</slot>
      </ForwardedSlotsInner>
    </div>
    <div class="forwarded-scoped">
      <ForwardedSlotsInner label="from inner">
        <template #default="{ label }">
          before
          <slot
            name="scoped"
            :label="label"
          />
          after
        </template>
      </ForwardedSlotsInner>
    </div>
    <div class="forwarded-outer-fallback">
      <ForwardedSlotsInner>
        <slot name="unfilled">
          <b>outer fallback</b>
        </slot>
      </ForwardedSlotsInner>
    </div>
    <div class="forwarded-inner-fallback">
      <ForwardedSlotsInner>
        <slot name="unfilled" />
      </ForwardedSlotsInner>
    </div>
    <div class="forwarded-deep">
      <ForwardedSlotsMiddle>
        <template #deep="{ label }">
          <slot
            name="deep"
            :label="label"
          />
        </template>
      </ForwardedSlotsMiddle>
    </div>
    <div class="forwarded-deep-fallback">
      <ForwardedSlotsMiddle>
        <template #deep>
          <slot name="unfilled" />
        </template>
      </ForwardedSlotsMiddle>
    </div>
    <div class="forwarded-conditional">
      <ForwardedSlotsInner>
        <slot
          v-if="$slots"
          name="item"
          :item="0"
        />
        <slot
          v-for="item in 2"
          name="item"
          :item="item"
        />
      </ForwardedSlotsInner>
    </div>
    <div class="forwarded-twice">
      <ForwardedSlotsInner
        v-for="label in ['first', 'second']"
        :key="label"
        :label="label"
      >
        <template #default="{ label: item }">
          <slot
            name="item"
            :item="item"
          />
        </template>
      </ForwardedSlotsInner>
    </div>
    <div class="forwarded-client">
      <ForwardedSlotsInner>
        <SlotEcho v-load-client>
          <slot name="client" />
        </SlotEcho>
      </ForwardedSlotsInner>
    </div>
    <div class="forwarded-link">
      <NuxtLink to="/">
        <slot name="link">
          link fallback
        </slot>
      </NuxtLink>
    </div>
    <ForwardedSlotsInner>
      <Teleport to="body">
        <div id="forwarded-teleport">
          teleported <slot name="teleported" />
        </div>
      </Teleport>
    </ForwardedSlotsInner>
  </div>
</template>
